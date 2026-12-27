import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import * as TipJar from "../src/components/TipJar.res.js"
import * as TxStatus from "../src/components/TxStatus.res.js"
import { fromYen } from "../src/domain/TipAmount.res.js"
import * as MetaMaskProvider from "../src/effects/MetaMaskProvider.res.js"

const hash = "0x" + "ab".repeat(32)
const recipient = "0x" + "cd".repeat(20)

function fixture(...responses) {
  const reads = []
  let sends = 0
  const provider = {
    async sendJpyc() {
      sends++
      return { TAG: "Ok", _0: hash }
    },
    waitForReceipt(id) {
      return MetaMaskProvider.waitForReceipt(() => ({
        async waitForTransactionReceipt(args) {
          reads.push(args.hash)
          const response = responses.shift()
          if (response instanceof Error) throw response
          return response
        },
      }), id)
    },
  }
  let state = { TAG: "Connected", address: "0x" + "12".repeat(20) }
  function dispatch(action) {
    state = TipJar.reducer(state, action)
  }
  return {
    submit: () => TipJar.submit(provider, recipient, fromYen(100), dispatch),
    retry: () => TipJar.retryReceipt(provider, state, dispatch),
    get state() { return state },
    get sends() { return sends },
    reads,
  }
}

test("a receipt timeout preserves the hash and retry checks it without sending again", async () => {
  const flow = fixture(new Error("RPC timeout"), { status: "success" })
  await flow.submit()
  assert.equal(flow.state.TAG, "Unconfirmed")
  assert.equal(flow.state.hash, hash)
  const markup = renderToStaticMarkup(createElement(TxStatus.make, { status: flow.state }))
  assert.ok(markup.includes("https://polygonscan.com/tx/" + hash))
  assert.doesNotMatch(markup, /送金に失敗|RPC timeout/)
  await flow.retry()
  assert.deepEqual(flow.state, { TAG: "Confirmed", hash })
  assert.deepEqual(flow.reads, [hash, hash])
  assert.equal(flow.sends, 1)
})

test("an explicit revert is terminal and retains the explorer link", async () => {
  const flow = fixture({ status: "reverted" })
  await flow.submit()
  assert.deepEqual(flow.state, { TAG: "Reverted", hash })
  const markup = renderToStaticMarkup(createElement(TxStatus.make, { status: flow.state }))
  assert.ok(markup.includes("https://polygonscan.com/tx/" + hash))
  assert.match(markup, /送金に失敗/)
  await flow.retry()
  assert.deepEqual(flow.reads, [hash])
  assert.equal(flow.sends, 1)
})

test("repeated lookup errors and unknown statuses cannot restart a payment", async () => {
  const flow = fixture(new Error("offline"), { status: "unknown" }, { status: "reverted" })
  await flow.submit()
  assert.equal(TipJar.reducer(flow.state, "Reset"), flow.state)
  const retry = flow.retry()
  assert.deepEqual(flow.state, { TAG: "Pending", hash })
  await flow.retry()
  await retry
  assert.deepEqual(flow.state, { TAG: "Unconfirmed", hash })
  await flow.retry()
  assert.deepEqual(flow.state, { TAG: "Reverted", hash })
  assert.deepEqual(flow.reads, [hash, hash, hash])
  assert.equal(flow.sends, 1)
})

test("wallet rejection before a hash is returned skips the receipt check", async () => {
  let state = { TAG: "Connected", address: recipient }
  const provider = {
    async sendJpyc() { return { TAG: "Error", _0: "rejected" } },
    waitForReceipt() { assert.fail("unexpected receipt lookup") },
  }
  await TipJar.submit(provider, recipient, fromYen(100), action => {
    state = TipJar.reducer(state, action)
  })
  assert.deepEqual(state, { TAG: "Failed", reason: "rejected" })
})
