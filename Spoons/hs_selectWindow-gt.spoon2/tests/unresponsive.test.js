// Tests of what this Spoon costs while an application does not answer the Accessibility API, as
// Music did during a library sync on 2026-11-23 (bead hammer2spoons-rr1.9).
//
// A test window's process is suspended with kill -STOP, so that it answers nothing, and resumed
// with kill -CONT when the test ends. The test measures hs.windowfilter's windows(), a property
// read from the suspended window, and opening the window chooser, first with macOS's default
// Accessibility timeout and then with hs.accessibilityTimeout set to 1 second. Each measurement
// is written to the console with [unresponsive]; ai/compare-hs.windowfilter.org records them.

const { choosersCapture, open, key, focus, interactive } = require("./chooser.js")

// Waits up to 60 s for the chooser's prompt, longer than openWait() allows, because the wait is
// what is measured. Returns the milliseconds since `started`, or null.
async function promptWait(t, started) {
    while (!interactive().promptIsOpen()) {
        if (Date.now() - started > 60000) return null
        await t.wait(0.05)
    }
    return Date.now() - started
}

function signal(name, pid) {
    return hs.task.runAsync("/bin/kill", [`-${name}`, String(pid)])
}

function milliseconds(fn) {
    const started = Date.now()
    const value = fn()
    return { ms: Date.now() - started, value }
}

module.exports = [
    {
        name: "while a window's application does not answer, the chooser still opens, and hs.accessibilityTimeout limits the wait",
        timeout: 180,
        run: async (t) => {
            const choosers = choosersCapture(t)
            const [stuck, other] = await t.windowsOpen(2)
            await focus(t, other)
            const pid = stuck.application.pid
            // Read before the process is suspended: afterwards each read waits for the timeout.
            const stuckTitle = stuck.title
            const timeoutBefore = hs.accessibilityTimeout
            t.cleanup(() => { hs.accessibilityTimeout = timeoutBefore })
            await signal("STOP", pid)
            t.cleanup(() => signal("CONT", pid))
            await t.wait(0.5)

            const filter = hs.windowfilter.create({ default: { allowRoles: ["AXStandardWindow", "AXDialog"], allowTitles: 1 } })
            const keep = () => {}
            filter.on("windowDestroyed", keep)
            const results = {}
            for (const timeout of [0, 1]) {
                hs.accessibilityTimeout = timeout
                const windows = milliseconds(() => filter.windows())
                const title = milliseconds(() => { try { return stuck.title } catch (e) { return `error: ${e.message}` } })
                const found = milliseconds(() => Boolean(hs.window.forID(stuck.id)))
                const started = Date.now()
                const chooser = open(t, () => t.spoon.windowSelect())
                const called = Date.now() - started
                const opened = await promptWait(t, started)
                await t.wait(0.3)
                const offered = choosers[choosers.length - 1].rows.some((r) => r.text === stuckTitle || r.text === "")
                if (opened !== null) await key(t, chooser, [], "escape")
                results[timeout] = { windowsMs: windows.ms, titleMs: title.ms, title: title.value, forIDMs: found.ms, forIDFound: found.value, windowSelectMs: called, chooserOpenMs: opened, offered }
                console.log(`[unresponsive] accessibilityTimeout ${timeout}: ${JSON.stringify(results[timeout])}`)
                await t.wait(1)
            }
            filter.off("windowDestroyed", keep)

            t.assert.ok(results[0].windowsMs < 1000, `windows() with the default timeout took ${results[0].windowsMs} ms`)
            t.assert.ok(results[1].titleMs < 2000, `a title read with a 1 s timeout took ${results[1].titleMs} ms`)
            for (const timeout of [0, 1]) {
                const r = results[timeout]
                t.assert.ok(r.chooserOpenMs !== null && r.chooserOpenMs < 3000, `the chooser took ${r.chooserOpenMs} ms to open with timeout ${timeout}`)
                t.assert.ok(!r.offered, `the suspended window was offered with timeout ${timeout}`)
            }
        }
    }
]
