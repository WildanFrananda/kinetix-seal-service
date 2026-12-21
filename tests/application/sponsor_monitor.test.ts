import assert from "node:assert/strict"
import { describe, it } from "node:test"

import SponsorMonitor from "../../src/application/sponsor_monitor.service.ts"
import FakeSponsorEventStore from "../fakes/fake_sponsor_event_store.ts"
import FakeSponsorWallet from "../fakes/fake_sponsor_wallet.ts"
import RecordingLogger from "../fakes/recording_logger.ts"
import RecordingSponsorGauges from "../fakes/recording_sponsor_gauges.ts"
import { snapshot } from "../fakes/snapshot.ts"

const thresholds = { minimumDustCoins: 3, minimumDust: 1n }

function monitorWith(wallet: FakeSponsorWallet, events: FakeSponsorEventStore): SponsorMonitor {
  return new SponsorMonitor(wallet, events, new RecordingSponsorGauges(), new RecordingLogger(), thresholds)
}

describe("the sponsor monitor", () => {
  it("reports syncing before it has observed anything", () => {
    const monitor = monitorWith(new FakeSponsorWallet(snapshot({})), new FakeSponsorEventStore())

    assert.equal(monitor.condition(), "syncing")
  })

  it("records a change once and stays quiet while nothing changes", async () => {
    const wallet = new FakeSponsorWallet(snapshot({}))
    const events = new FakeSponsorEventStore()
    const monitor = monitorWith(wallet, events)

    await monitor.observe()
    await monitor.observe()

    assert.equal(events.recorded.length, 1)
    assert.equal(events.recorded[0]?.condition, "healthy")
  })

  it("records the loss of every DUST coin", async () => {
    const wallet = new FakeSponsorWallet(snapshot({}))
    const events = new FakeSponsorEventStore()
    const monitor = monitorWith(wallet, events)

    await monitor.observe()
    wallet.next = snapshot({ dustCoins: 0, dustBalance: 0n })

    assert.equal(await monitor.observe(), "no_dust")
    assert.deepEqual(
      events.recorded.map((event) => event.condition),
      ["healthy", "no_dust"]
    )
  })

  it("resumes from the last recorded event, so a restart does not repeat it", async () => {
    const events = new FakeSponsorEventStore()

    await monitorWith(new FakeSponsorWallet(snapshot({})), events).observe()

    const restarted = monitorWith(new FakeSponsorWallet(snapshot({})), events)

    await restarted.resume()
    await restarted.observe()

    assert.equal(events.recorded.length, 1)
  })

  it("stays syncing at startup while the wallet has not caught up yet", async () => {
    const wallet = new FakeSponsorWallet(snapshot({ synced: false, observedAt: new Date("2026-12-21T00:00:00Z") }))
    const events = new FakeSponsorEventStore()
    const monitor = monitorWith(wallet, events)

    assert.equal(await monitor.observe(), "syncing")

    wallet.next = snapshot({ synced: false, observedAt: new Date("2026-12-21T00:00:30Z") })

    assert.equal(await monitor.observe(), "syncing")
    assert.equal(events.recorded.length, 1)
  })

  it("holds the previous condition across a brief websocket reconnect within the resync grace window", async () => {
    const wallet = new FakeSponsorWallet(snapshot({ synced: true, observedAt: new Date("2026-12-21T00:00:00Z") }))
    const events = new FakeSponsorEventStore()
    const gauges = new RecordingSponsorGauges()
    const monitor = new SponsorMonitor(wallet, events, gauges, new RecordingLogger(), thresholds, 90_000)

    assert.equal(await monitor.observe(), "healthy")

    wallet.next = snapshot({ synced: false, observedAt: new Date("2026-12-21T00:00:30Z") })
    assert.equal(await monitor.observe(), "healthy")

    wallet.next = snapshot({ synced: false, observedAt: new Date("2026-12-21T00:01:30Z") })
    assert.equal(await monitor.observe(), "healthy")

    wallet.next = snapshot({ synced: true, observedAt: new Date("2026-12-21T00:02:00Z") })
    assert.equal(await monitor.observe(), "healthy")
    assert.equal(events.recorded.length, 1)
    assert.deepEqual(gauges.observed, ["healthy", "healthy", "healthy", "healthy"])
  })

  it("transitions to syncing when the wallet stays unsynced past the resync grace window", async () => {
    const wallet = new FakeSponsorWallet(snapshot({ synced: true, observedAt: new Date("2026-12-21T00:00:00Z") }))
    const events = new FakeSponsorEventStore()
    const monitor = new SponsorMonitor(
      wallet,
      events,
      new RecordingSponsorGauges(),
      new RecordingLogger(),
      thresholds,
      90_000
    )

    assert.equal(await monitor.observe(), "healthy")

    wallet.next = snapshot({ synced: false, observedAt: new Date("2026-12-21T00:00:30Z") })
    assert.equal(await monitor.observe(), "healthy")

    wallet.next = snapshot({ synced: false, observedAt: new Date("2026-12-21T00:02:00Z") })
    assert.equal(await monitor.observe(), "syncing")
    assert.deepEqual(
      events.recorded.map((event) => event.condition),
      ["healthy", "syncing"]
    )
  })

  it("resets the resync grace timer after catching back up", async () => {
    const wallet = new FakeSponsorWallet(snapshot({ synced: true, observedAt: new Date("2026-12-21T00:00:00Z") }))
    const events = new FakeSponsorEventStore()
    const monitor = new SponsorMonitor(
      wallet,
      events,
      new RecordingSponsorGauges(),
      new RecordingLogger(),
      thresholds,
      90_000
    )

    assert.equal(await monitor.observe(), "healthy")

    wallet.next = snapshot({ synced: false, observedAt: new Date("2026-12-21T00:00:30Z") })
    assert.equal(await monitor.observe(), "healthy")

    wallet.next = snapshot({ synced: true, observedAt: new Date("2026-12-21T00:01:00Z") })
    assert.equal(await monitor.observe(), "healthy")

    wallet.next = snapshot({ synced: false, observedAt: new Date("2026-12-21T00:05:00Z") })
    assert.equal(await monitor.observe(), "healthy")
    assert.equal(events.recorded.length, 1)
  })
})
