// Tests of the decoding and of the text report, as the readme describes them under "Functions"
// and "What the report can and cannot say". None of them opens a window or a chooser.

// The VDOs of a 1 m passive USB4 cable rated for 240 W, read from a real cable on 2026-12-13.
const PASSIVE_240W = [0x1C602B1D, 0x00000000, 0x15370001, 0x110A2643]

// An optical active cable built bit by bit from USB PD 3.2, section 6.4.4.3.1.
const ACTIVE_HEADER = (4 << 27) | 0x1234
const ACTIVE_CABLE1 = (2 << 18) | (9 << 13) | (3 << 11) | (2 << 5) | 4
const ACTIVE_CABLE2 = ((70 << 24) | (80 << 16) | (1 << 10) | (1 << 9) | (1 << 3)) >>> 0

// A port as portsRead() returns it, with nothing connected but a charger.
function portUnmarked(offersMaxWatts) {
    return {
        number: 3,
        connected: true,
        cable: null,
        partner: null,
        power: { contractText: null, offers: [`20 V × 5 A (${offersMaxWatts} W)`], offersMaxWatts: offersMaxWatts, typeCText: null },
        links: [],
        counts: {},
        raw: []
    }
}

module.exports = [
    {
        name: "cableVdosDecode() decodes a passive 240 W USB4 cable",
        run: (t) => {
            const c = t.spoon.cableVdosDecode(PASSIVE_240W, 3)
            t.assert.equal(c.kindText, "Passive cable", "the type")
            t.assert.equal(c.gbps, 40, "the speed")
            t.assert.equal(c.speedText, "USB4 Gen 3", "the speed's name")
            t.assert.equal(c.amps, 5, "the current")
            t.assert.equal(c.volts, 50, "the highest voltage")
            t.assert.equal(c.epr, true, "EPR")
            t.assert.equal(c.watts, 240, "the power")
            t.assert.equal(c.vendorId, 0x2B1D, "the vendor ID")
            t.assert.equal(c.productId, 0x1537, "the product ID")
            t.assert.equal(c.certificationId, 0, "the certification ID")
            t.assert.equal(c.latencyText, "under 10 ns (about 1 m)", "the signal delay")
            t.assert.equal(c.plugText, "USB-C", "the far end")
        }
    },
    {
        name: "cableVdosDecode() decodes an active optical cable's second VDO",
        run: (t) => {
            const c = t.spoon.cableVdosDecode([ACTIVE_HEADER, 0, 0, ACTIVE_CABLE1, ACTIVE_CABLE2], 3)
            t.assert.equal(c.kindText, "Active cable", "the type")
            t.assert.equal(c.gbps, 80, "the speed")
            t.assert.equal(c.watts, 100, "the power, 20 V × 5 A without EPR")
            t.assert.equal(c.latencyText, "1000 ns (about 200 m)", "the signal delay")
            t.assert.equal(c.terminationText, "both ends active", "the termination")
            t.assert.equal(c.optical, true, "optical")
            t.assert.equal(c.elementText, "retimer", "the active element")
            t.assert.equal(c.usb4, true, "USB4 supported, which a 0 bit means")
            t.assert.equal(c.lanes, 2, "the lanes")
            t.assert.equal(c.maxTemperature, 70, "the operating temperature")
            t.assert.equal(c.shutdownTemperature, 80, "the shutdown temperature")
        }
    },
    {
        name: "cableVdosDecode() leaves out the voltage and EPR of a cable before PD revision 3",
        run: (t) => {
            const c = t.spoon.cableVdosDecode(PASSIVE_240W, 2)
            t.assert.equal(c.volts, undefined, "the highest voltage")
            t.assert.equal(c.epr, undefined, "EPR")
            t.assert.equal(c.watts, 100, "the power, at 20 V")
        }
    },
    {
        name: "reportText() says a cable without an e-marker limits a 100 W charger to 60 W",
        run: (t) => {
            const text = t.spoon.reportText([portUnmarked(100)])
            t.assert.ok(text.includes("USB-C port 3: no e-marker reported"), "the heading")
            t.assert.ok(text.includes("E-marker         none reported"), "the e-marker row")
            t.assert.ok(text.includes("The cable limits power to 60 W; the charger offers up to 100 W."), "the limit")
        }
    },
    {
        name: "portsRead() returns the Mac's USB-C ports, numbered, in order",
        timeout: 10,
        run: async (t) => {
            const ports = await t.spoon.portsRead()
            t.assert.ok(ports.length > 0, "at least one USB-C port")
            for (const port of ports) {
                t.assert.equal(typeof port.number, "number", "a port's number")
                t.assert.equal(typeof port.connected, "boolean", `port ${port.number}'s connected`)
            }
            const numbers = ports.map((p) => p.number)
            t.assert.equal(numbers.join(","), [...numbers].sort((a, b) => a - b).join(","), "the order")
        }
    },
    {
        name: "cableReportShow() without a port asks through hs_interactive-gt's choice reader, one row per connected port, and a cancel returns null",
        timeout: 10,
        run: async (t) => {
            const interactive = hs.spoons["hs_interactive-gt"]
            const original = interactive.readers.choice.prompted
            const calls = []
            interactive.readers.choice.prompted = (context, parameter) => {
                calls.push(parameter)
                return interactive.CANCEL
            }
            t.cleanup(() => { interactive.readers.choice.prompted = original })

            const connected = (await t.spoon.portsRead()).filter((p) => p.connected)
            if (!connected.length) t.skip("no USB-C cable is connected")
            const result = await t.spoon.cableReportShow()
            t.assert.equal(result, null, "the result of a cancel")
            t.assert.equal(calls.length, 1, "calls of the choice reader")
            const values = calls[0].choices.map((c) => c.value)
            const expected = connected.map((p) => p.number)
            if (expected.length > 1) expected.unshift("all")
            t.assert.equal(values.join(","), expected.join(","), "the rows' values")
            t.assert.equal(calls[0].placeholder, "USB-C port", "the placeholder")
        }
    },
    {
        name: "portReader is a reader that gives the chosen port's number",
        timeout: 10,
        run: async (t) => {
            const interactive = hs.spoons["hs_interactive-gt"]
            const original = interactive.readers.choice.prompted
            interactive.readers.choice.prompted = (context, parameter) => parameter.choices[parameter.choices.length - 1].value
            t.cleanup(() => { interactive.readers.choice.prompted = original })

            const connected = (await t.spoon.portsRead()).filter((p) => p.connected)
            if (!connected.length) t.skip("no USB-C cable is connected")
            const read = await interactive.readerRun(t.spoon.portReader)
            t.assert.equal(read, connected[connected.length - 1].number, "the port read")
        }
    },
    {
        name: "bindHotkeys() accepts only cableReportShow",
        run: (t) => {
            let message = null
            try {
                t.spoon.bindHotkeys({ menuShow: [["cmd"], "u"] })
            } catch (e) {
                message = e.message
            }
            t.assert.ok(message && message.includes("only cableReportShow"), `the error, got ${message}`)
        }
    }
]
