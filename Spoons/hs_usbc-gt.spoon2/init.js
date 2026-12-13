// hs_usbc-gt — reports what each connected USB-C cable can do, and what is using it.
//
// macOS publishes the state of every USB-C port in the IORegistry: the identity that the cable's
// e-marker chip reports, the identity of the device at the other end, the power the charger
// offers and the contract the Mac negotiated, and the data and video links that are running.
// This Spoon reads that state with one run of ioreg, decodes it, and shows a report for the
// port the user chooses.
//
// The cable's capabilities are in the VDOs (Vendor Defined Objects) of its Discover Identity
// response, four or five 32-bit words whose layout the USB Power Delivery specification defines.
// The decoding below follows USB PD revision 3.2, section 6.4.4.3.1.
//
// Nothing is read until the user asks: no watcher and no timer. A report costs one ioreg
// process, which took about 20 ms and printed about 100 KB on 2026-12-13.

const SPOON_NAME = "hs_usbc-gt"
const DOCUMENTATION = "https://github.com/dmgerman/hammer2spoons/tree/main/Spoons"

const IOREG = "/usr/sbin/ioreg"
// -a prints a property list, -l includes the properties of every entry in each subtree, -r -c
// IOPort prints the subtree of every port controller.
const IOREG_ARGUMENTS = ["-a", "-l", "-r", "-c", "IOPort", "-w0"]

// hs.plist.fromString() turns a <data> value into an empty object, which loses the VDOs. Each
// <data> value is therefore rewritten as a string holding its base64 text, behind this marker,
// before the property list is parsed. This is a limitation of Hammerspoon 2, not of macOS.
const DATA_MARKER = "hs_usbc-gt-data:"

const MESSAGE_HANDLER = "usbc"

/**
 * The Spoon `name`, which this Spoon cannot work without. Throws, naming the Spoon and referring
 * to its documentation, when it is not loaded.
 */
function spoonRequired(name) {
    const spoon = hs.spoons[name]
    if (spoon) return spoon
    throw new Error(`${SPOON_NAME} needs ${name}, which is not loaded. See ${DOCUMENTATION}/${name}.spoon2`)
}

function alert(message) {
    hs.ui.alert(message).duration(2).show()
}

// MARK: - User-configurable settings

const config = {
    // Size of the report window, in points.
    windowWidth: 760,
    windowHeight: 720,
    // If true, the report ends each port with the raw values it was decoded from: the VDOs in
    // hexadecimal and the registry's own descriptions.
    rawValuesShow: true
}

// MARK: - Reading the registry

/**
 * Decode base64 text into bytes.
 *
 * @param {string} text Base64 text, without whitespace.
 * @returns {number[]}
 */
function base64Decode(text) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    const bytes = []
    let buffer = 0
    let bits = 0
    for (const character of text) {
        if (character === "=") break
        const value = alphabet.indexOf(character)
        if (value < 0) continue
        buffer = (buffer << 6) | value
        bits += 6
        if (bits >= 8) {
            bits -= 8
            bytes.push((buffer >> bits) & 0xff)
        }
    }
    return bytes
}

/**
 * The bytes of a <data> value, as registryParse() left it, or null for any other value.
 */
function dataBytes(value) {
    if (typeof value !== "string" || !value.startsWith(DATA_MARKER)) return null
    return base64Decode(value.slice(DATA_MARKER.length))
}

/**
 * A VDO as a number. The registry stores each VDO as four bytes, least significant first.
 *
 * @returns {number|null} An unsigned 32-bit number, or null when the value is not four bytes.
 */
function vdoFromData(value) {
    const bytes = dataBytes(value)
    if (!bytes || bytes.length !== 4) return null
    return (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0
}

/**
 * Parse ioreg's property list output.
 *
 * @param {string} xml The output of ioreg -a.
 * @returns {object[]} One dictionary per port controller, its subtree in IORegistryEntryChildren.
 */
function registryParse(xml) {
    const rewritten = xml.replace(/<data>([^<]*)<\/data>/g, (whole, base64) =>
        `<string>${DATA_MARKER}${base64.replace(/\s+/g, "")}</string>`)
    const parsed = hs.plist.fromString(rewritten)
    if (!parsed) throw new Error(`${SPOON_NAME}: the output of ioreg could not be parsed`)
    return Array.isArray(parsed) ? parsed : [parsed]
}

/**
 * Run ioreg and parse what it prints.
 *
 * @returns {Promise<object[]>} The port controllers, as registryParse() returns them.
 */
function registryRead() {
    return new Promise((resolve, reject) => {
        const chunks = []
        const task = hs.task.create(IOREG, IOREG_ARGUMENTS, (exitCode, exitReason, error) => {
            if (exitCode !== 0) {
                reject(new Error(`${SPOON_NAME}: ioreg ended with ${exitCode} (${exitReason})${error ? ": " + error : ""}`))
                return
            }
            try {
                resolve(registryParse(chunks.join("")))
            } catch (e) {
                reject(e)
            }
        }, null, (stream, data) => {
            if (stream === "stdout") chunks.push(data)
        })
        if (!task) {
            reject(new Error(`${SPOON_NAME}: ioreg could not be started`))
            return
        }
        task.start()
    })
}

/** Every entry below `entry` in the registry, depth first. */
function descendants(entry) {
    const found = []
    const visit = (node) => {
        for (const child of node.IORegistryEntryChildren || []) {
            found.push(child)
            visit(child)
        }
    }
    visit(entry)
    return found
}

// MARK: - Decoding

// The SOP' Product Type in bits 29 to 27 of a cable's ID Header VDO.
const CABLE_TYPES = { 3: "Passive cable", 4: "Active cable", 6: "VCONN-powered device" }

// The SOP Product Types of the device at the other end: bits 29 to 27 as a UFP, 25 to 23 as a DFP.
const PARTNER_UFP_TYPES = { 1: "PDUSB hub", 2: "PDUSB peripheral", 3: "power supply", 5: "alternate mode adapter" }
const PARTNER_DFP_TYPES = { 1: "PDUSB hub", 2: "PDUSB host", 3: "power brick" }

// Bits 2 to 0 of the Cable VDO: the fastest USB signalling the cable carries. A USB-C cable has
// two lanes, which USB 3.2 Gen 2x2 and USB4 use together.
const CABLE_SPEEDS = [
    { text: "USB 2.0 only", gbps: 0.48 },
    { text: "USB 3.2 Gen 1", gbps: 5 },
    { text: "USB 3.2 Gen 2 / USB4 Gen 2", gbps: 20 },
    { text: "USB4 Gen 3", gbps: 40 },
    { text: "USB4 Gen 4", gbps: 80 }
]

// Bits 6 to 5: the current the cable is rated for.
const CABLE_CURRENTS = { 1: 3, 2: 5 }

// Bits 10 to 9: the highest VBUS voltage. 30 V and 40 V are deprecated.
const CABLE_VOLTAGES = [20, 30, 40, 50]

// EPR (Extended Power Range) runs at up to 48 V on a cable marked for 50 V.
const EPR_VOLTS = 48
const SPR_VOLTS = 20

// A cable without an e-marker may carry at most 3 A, by the USB Type-C specification.
const UNMARKED_AMPS = 3

// CableSpeed of a Thunderbolt or USB4 (CIO) link: what the controller found the cable capable of.
// The values were matched to speeds by WhatCable's survey of 412 ports.
const CIO_CABLE_SPEEDS = { 2: 20, 3: 40, 4: 80 }

const bits = (value, high, low) => (value >>> low) & ((1 << (high - low + 1)) - 1)
const bit = (value, n) => (value >>> n) & 1
const hex = (value, digits) => "0x" + value.toString(16).toUpperCase().padStart(digits, "0")
const gbpsText = (gbps) => (gbps < 1 ? `${gbps * 1000} Mbps` : `${gbps} Gbps`)
const wattsText = (watts) => `${Math.round(watts * 10) / 10} W`

/** The signal propagation delay in bits 16 to 13 of a cable VDO, with the length it implies. */
function latencyText(code) {
    if (code === 1) return "under 10 ns (about 1 m)"
    if (code >= 2 && code <= 7) return `${(code - 1) * 10}–${code * 10} ns (about ${code} m)`
    if (code === 8) return "over 70 ns (over 7 m)"
    // Optical active cables.
    if (code >= 9 && code <= 11) return `${(code - 8) * 1000} ns (about ${(code - 8) * 200} m)`
    return `unknown (${code})`
}

/**
 * Decode a cable's Discover Identity VDOs.
 *
 * @param {number[]} vdos ID Header, Cert Stat, Product, then one Cable VDO, or two for an active
 *        cable.
 * @param {number} revision The PD revision the cable reported. Before revision 3, bits 17 to 9 had
 *        other meanings, so the voltage and EPR are not decoded.
 * @returns {object} The decoded fields, each a number, a boolean or a string.
 */
function cableVdosDecode(vdos, revision) {
    const [header, certification, product, cable, cable2] = vdos
    const kind = bits(header, 29, 27)
    const decoded = {
        kind: kind,
        kindText: CABLE_TYPES[kind] || `unknown (${kind})`,
        active: kind === 4,
        vendorId: bits(header, 15, 0),
        modal: bit(header, 26) === 1,
        certificationId: certification,
        productId: bits(product, 31, 16),
        bcdDevice: bits(product, 15, 0)
    }
    if (cable === undefined) return decoded

    const speedCode = bits(cable, 2, 0)
    const speed = CABLE_SPEEDS[speedCode]
    decoded.speedText = speed ? speed.text : `unknown (${speedCode})`
    decoded.gbps = speed ? speed.gbps : null
    decoded.amps = CABLE_CURRENTS[bits(cable, 6, 5)] || null
    decoded.latencyText = latencyText(bits(cable, 16, 13))
    const plug = bits(cable, 19, 18)
    decoded.plugText = plug === 2 ? "USB-C" : plug === 3 ? "captive (part of a device)" : `other (${plug})`
    decoded.hardwareVersion = bits(cable, 31, 28)
    decoded.firmwareVersion = bits(cable, 27, 24)
    const termination = bits(cable, 12, 11)
    decoded.terminationText = ["VCONN not required", "VCONN required", "one end active", "both ends active"][termination]
    if (revision >= 3) {
        decoded.volts = CABLE_VOLTAGES[bits(cable, 10, 9)]
        decoded.epr = bit(cable, 17) === 1
    }
    if (decoded.amps) {
        const volts = decoded.epr && decoded.volts === 50 ? EPR_VOLTS : SPR_VOLTS
        decoded.watts = decoded.amps * volts
        decoded.wattsText = `${decoded.watts} W (${volts} V × ${decoded.amps} A)`
    }

    if (decoded.active) {
        decoded.sbuText = bit(cable, 8) === 1 ? "not supported" : bit(cable, 7) === 1 ? "active" : "passive"
        decoded.vbusThrough = bit(cable, 4) === 1
        decoded.sopDoublePrime = bit(cable, 3) === 1
    }
    if (decoded.active && cable2 !== undefined) {
        decoded.optical = bit(cable2, 10) === 1
        decoded.elementText = bit(cable2, 9) === 1 ? "retimer" : "redriver"
        decoded.usb4 = bit(cable2, 8) === 0
        decoded.usb32 = bit(cable2, 4) === 0
        decoded.usb2 = bit(cable2, 5) === 0
        decoded.lanes = bit(cable2, 3) === 1 ? 2 : 1
        decoded.opticallyIsolated = bit(cable2, 2) === 1
        decoded.asymmetric = bit(cable2, 1) === 1
        decoded.maxTemperature = bits(cable2, 31, 24)
        decoded.shutdownTemperature = bits(cable2, 23, 16)
    }
    return decoded
}

/**
 * Decode the ID Header VDO of the device at the other end of the cable.
 *
 * @returns {object} `{vendorId, ufpText, dfpText, usbHost, usbDevice}`.
 */
function partnerHeaderDecode(header) {
    return {
        vendorId: bits(header, 15, 0),
        usbHost: bit(header, 31) === 1,
        usbDevice: bit(header, 30) === 1,
        ufpText: PARTNER_UFP_TYPES[bits(header, 29, 27)] || null,
        dfpText: PARTNER_DFP_TYPES[bits(header, 25, 23)] || null
    }
}

/** A power offer, from an option of an IOPortFeaturePowerSource. */
function powerOptionText(option) {
    const kind = String(option.Class || "").replace("IOPortFeaturePowerSourceOption", "")
    const amps = option["Max Current (mA)"] / 1000
    const watts = option["Max Power (mW)"] / 1000
    let text
    if (option["Voltage (mV)"] !== undefined) {
        text = `${option["Voltage (mV)"] / 1000} V × ${amps} A`
    } else if (option["Min Voltage (mV)"] !== undefined) {
        text = `${option["Min Voltage (mV)"] / 1000}–${option["Max Voltage (mV)"] / 1000} V × ${amps} A`
    } else {
        text = `${amps} A`
    }
    if (!isNaN(watts)) text += ` (${wattsText(watts)})`
    if (kind && kind !== "Fixed") text += `, ${kind}`
    return text
}

/** The VDOs in a component's Metadata, as numbers; an empty list when there are none. */
function componentVdos(component) {
    const metadata = (component && component.Metadata) || {}
    return (metadata.VDOs || []).map(vdoFromData).filter((v) => v !== null)
}

const deviceName = (manufacturer, product) =>
    [manufacturer, product].filter((s) => s && String(s).trim()).join(" ") || null

/**
 * Describe one USB-C port from its subtree in the registry.
 *
 * @param {object} entry A port controller, as registryParse() returns it.
 * @returns {object} The port: `{number, name, connected, cable, partner, power, links, counts,
 *          raw}`.
 */
function portDescribe(entry) {
    const nodes = descendants(entry)
    const ofClass = (name) => nodes.filter((n) => n.IOObjectClass === name)
    const sopPrime = ofClass("IOPortTransportComponentCCUSBPDSOPp")[0]
    const sopDoublePrime = ofClass("IOPortTransportComponentCCUSBPDSOPpp")[0]
    const sop = ofClass("IOPortTransportComponentCCUSBPDSOP")[0]
    const cio = ofClass("IOPortTransportStateCIO").filter((n) => n.Active)[0]
    const transports = nodes.filter((n) => String(n.IOObjectClass).startsWith("IOPortTransportState") &&
        n.IOObjectClass !== "IOPortTransportStateCC" && n.Active)

    const port = {
        number: entry.PortNumber,
        name: entry.PortDescription || entry.Description || entry.IORegistryEntryName,
        connected: entry.ConnectionActive === true,
        cable: null,
        partner: null,
        power: null,
        links: [],
        counts: {
            connections: entry.ConnectionCount,
            plugEvents: entry["Plug Event Count"],
            overcurrent: entry["Overcurrent Count"]
        },
        raw: []
    }

    // The cable.
    if (sopPrime) {
        const vdos = componentVdos(sopPrime)
        const revision = sopPrime["Specification Revision"]
        port.cable = vdos.length >= 3 ? cableVdosDecode(vdos, revision) : {
            kindText: sopPrime["Product Type Description"] || "unknown",
            vendorId: sopPrime["Vendor ID"],
            productId: sopPrime["Product ID"]
        }
        port.cable.revision = revision
        port.cable.vdos = vdos
        port.cable.secondPlug = Boolean(sopDoublePrime)
        port.raw.push(["Cable VDOs", vdos.map((v) => hex(v, 8)).join(" ")])
    }
    if (cio && CIO_CABLE_SPEEDS[cio.CableSpeed]) {
        port.cioCableGbps = CIO_CABLE_SPEEDS[cio.CableSpeed]
    }
    if (cio) port.raw.push(["Thunderbolt CableSpeed, CableGeneration", `${cio.CableSpeed}, ${cio.CableGeneration}`])
    port.activeCable = entry.ActiveCable === true
    port.opticalCable = entry.OpticalCable === true

    // The device at the other end.
    if (sop || cio) {
        const vdos = componentVdos(sop)
        const partner = vdos.length ? partnerHeaderDecode(vdos[0]) : { vendorId: sop ? sop["Vendor ID"] : null }
        const usbDirect = transports.find((t) => !t.Tunneled && t.Product)
        partner.name = cio
            ? deviceName(cio["Device Vendor Name"], cio["Device Model Name"])
            : usbDirect ? deviceName(usbDirect.Manufacturer, usbDirect.Product) : null
        port.partner = partner
        if (vdos.length) port.raw.push(["Partner VDOs", vdos.map((v) => hex(v, 8)).join(" ")])
    }

    // Power.
    const sources = ofClass("IOPortFeaturePowerSource")
    const pd = sources.find((s) => s.PowerSourceName === "USB-PD")
    const winning = sources.map((s) => s.WinningPowerSourceOption).find((o) => o)
    if (sources.length) {
        const offerVolts = (o) => o["Voltage (mV)"] !== undefined ? o["Voltage (mV)"] : (o["Min Voltage (mV)"] || 0)
        const offers = (pd ? (pd.PowerSourceOptions || []) : []).slice().sort((a, b) => offerVolts(a) - offerVolts(b))
        const typeC = sources.find((s) => s.PowerSourceName === "TypeC")
        port.power = {
            contractText: winning ? powerOptionText(winning) : null,
            contractWatts: winning ? winning["Max Power (mW)"] / 1000 : null,
            offers: offers.map(powerOptionText),
            offersMaxWatts: offers.length ? Math.max(...offers.map((o) => o["Max Power (mW)"] / 1000)) : null,
            typeCText: typeC && typeC.PowerSourceOptions && typeC.PowerSourceOptions[0]
                ? powerOptionText(typeC.PowerSourceOptions[0]) : null
        }
    }

    // Data and video links.
    for (const t of transports) {
        const kind = t.TransportTypeDescription
        const link = { kind: kind, tunneled: t.Tunneled === true, rate: null, device: null }
        if (kind === "USB2" || kind === "USB3") {
            link.kind = kind === "USB2" ? "USB 2" : "USB 3"
            link.rate = t.DataRateDescription && t.DataRateDescription !== "None" ? t.DataRateDescription : null
            link.device = deviceName(t.Manufacturer, t.Product)
        } else if (kind === "CIO") {
            link.kind = "Thunderbolt / USB4"
            link.device = deviceName(t["Device Vendor Name"], t["Device Model Name"])
            if (port.cioCableGbps) link.rate = `cable capable of ${port.cioCableGbps} Gbps`
        } else if (kind === "DisplayPort") {
            link.device = t.ProductName || null
            if (t.LinkRateDescription) {
                link.rate = t.LinkRateDescription + (t.LaneCount ? ` × ${t.LaneCount} lanes` : "")
            }
        }
        port.links.push(link)
    }

    port.raw.push(["Transports active", (entry.TransportsActive || []).join(", ")])
    port.raw.push(["Transports supported", (entry.TransportsSupported || []).join(", ")])
    return port
}

/**
 * Read every USB-C port of this Mac.
 *
 * @returns {Promise<object[]>} One object per port, as portDescribe() returns it, in port order.
 */
function portsRead() {
    return registryRead().then((entries) => entries
        .filter((e) => e.PortTypeDescription === "USB-C")
        .map(portDescribe)
        .sort((a, b) => a.number - b.number))
}

// MARK: - The report

/** A one-line description of a port's cable, for the chooser and the report's heading. */
function cableSummary(port) {
    const cable = port.cable
    if (!cable) return "no e-marker reported"
    const parts = [cable.kindText]
    if (cable.gbps) parts.push(gbpsText(cable.gbps))
    if (cable.watts) parts.push(`${cable.watts} W`)
    else if (cable.amps) parts.push(`${cable.amps} A`)
    return parts.join(", ")
}

/** A one-line description of what is using a port, for the chooser. */
function usageSummary(port) {
    const parts = []
    if (port.partner && port.partner.name) parts.push(port.partner.name)
    if (port.power && port.power.contractWatts) parts.push(`power in ${wattsText(port.power.contractWatts)}`)
    const kinds = [...new Set(port.links.map((l) => l.kind))]
    if (kinds.length) parts.push(kinds.join(", "))
    return parts.join(" · ") || "nothing active"
}

const yesNo = (value) => (value ? "yes" : "no")

/**
 * The report on one port, as groups of rows.
 *
 * @returns {object[]} `[{title, rows: [[label, value]]}]`.
 */
function portReport(port) {
    const groups = []
    const cable = port.cable

    const cableRows = []
    if (!cable) {
        cableRows.push(["E-marker", "none reported"])
        cableRows.push(["What that means",
            "Either the cable has no e-marker, or macOS has not read it. A USB-C cable needs an " +
            "e-marker to carry more than 3 A, and every full-featured USB 3 or USB4 cable has one, so " +
            "a cable without one is limited to 3 A, which is 60 W at 20 V."])
    } else {
        cableRows.push(["Type", cable.kindText + (cable.active && cable.elementText ? `, ${cable.elementText}` : "") +
            (cable.optical ? ", optical" : "")])
        if (cable.speedText) cableRows.push(["Data", `${cable.speedText}, up to ${gbpsText(cable.gbps)}`])
        if (cable.wattsText) cableRows.push(["Power", cable.wattsText])
        else if (cable.amps) cableRows.push(["Current", `${cable.amps} A`])
        if (cable.volts) cableRows.push(["Highest voltage", `${cable.volts} V` + (cable.epr ? ", EPR capable" : ", not EPR capable")])
        if (cable.latencyText) cableRows.push(["Signal delay", cable.latencyText])
        if (cable.plugText) cableRows.push(["Far end", cable.plugText])
        if (cable.terminationText) cableRows.push(["Termination", cable.terminationText])
        if (cable.active) {
            if (cable.usb4 !== undefined) {
                cableRows.push(["Protocols", [cable.usb4 && "USB4", cable.usb32 && "USB 3.2", cable.usb2 && "USB 2.0"]
                    .filter(Boolean).join(", ") + `, ${cable.lanes} lane${cable.lanes === 1 ? "" : "s"}` +
                    (cable.asymmetric ? ", asymmetric mode" : "")])
                cableRows.push(["Temperatures", `operates up to ${cable.maxTemperature} °C, shuts down at ${cable.shutdownTemperature} °C`])
            }
            if (cable.sbuText) cableRows.push(["SBU wires", cable.sbuText])
        }
        cableRows.push(["Vendor ID", cable.vendorId !== undefined ? hex(cable.vendorId, 4) : "unknown"])
        if (cable.productId !== undefined) {
            cableRows.push(["Product ID", hex(cable.productId, 4) +
                (cable.bcdDevice !== undefined ? `, release ${hex(cable.bcdDevice, 4)}` : "")])
        }
        if (cable.certificationId !== undefined) {
            cableRows.push(["USB-IF certification ID", cable.certificationId ? String(cable.certificationId) : "none"])
        }
        if (cable.hardwareVersion !== undefined) {
            cableRows.push(["Hardware, firmware", `${cable.hardwareVersion}, ${cable.firmwareVersion}`])
        }
        if (cable.revision !== undefined) cableRows.push(["USB PD revision", String(cable.revision)])
    }
    if (port.cioCableGbps) cableRows.push(["Thunderbolt controller", `found the cable capable of ${port.cioCableGbps} Gbps`])
    groups.push({ title: "Cable", rows: cableRows })

    if (port.partner) {
        const partner = port.partner
        const rows = []
        if (partner.name) rows.push(["Name", partner.name])
        const roles = [partner.dfpText, partner.ufpText].filter(Boolean)
        if (roles.length) rows.push(["Kind", roles.join(", ")])
        if (partner.usbHost !== undefined) {
            rows.push(["USB data", [partner.usbHost && "can be a host", partner.usbDevice && "can be a device"]
                .filter(Boolean).join(", ") || "none"])
        }
        if (partner.vendorId) rows.push(["Vendor ID", hex(partner.vendorId, 4)])
        groups.push({ title: "Other end", rows: rows })
    }

    if (port.power) {
        const power = port.power
        const rows = []
        rows.push(["Contract", power.contractText || "none; the Mac is not drawing power from this port"])
        if (power.offers.length) rows.push(["Charger offers", power.offers.join("; ")])
        if (power.typeCText) rows.push(["USB-C current", power.typeCText])
        const cableWatts = cable && cable.watts ? cable.watts : cable ? null : UNMARKED_AMPS * SPR_VOLTS
        if (cableWatts && power.offersMaxWatts) {
            rows.push(["Limit", power.offersMaxWatts > cableWatts
                ? `The cable limits power to ${cableWatts} W; the charger offers up to ${wattsText(power.offersMaxWatts)}.`
                : `The cable carries up to ${cableWatts} W; the charger offers up to ${wattsText(power.offersMaxWatts)}.`])
        }
        groups.push({ title: "Power", rows: rows })
    }

    const linkRows = port.links.map((link) => [link.kind,
        [link.device, link.rate, link.tunneled ? "through Thunderbolt / USB4" : null].filter(Boolean).join(", ") || "active"])
    groups.push({ title: "Data and video", rows: linkRows.length ? linkRows : [["Links", "none active"]] })

    const connectionRows = []
    if (port.counts.connections !== undefined) connectionRows.push(["Connections since start", String(port.counts.connections)])
    if (port.counts.overcurrent !== undefined) connectionRows.push(["Overcurrent events", String(port.counts.overcurrent)])
    if (connectionRows.length) groups.push({ title: "Port", rows: connectionRows })

    if (config.rawValuesShow && port.raw.length) groups.push({ title: "Raw values", rows: port.raw })
    return groups
}

/** The heading of a port's report. */
const portTitle = (port) => `USB-C port ${port.number}: ${cableSummary(port)}`

/**
 * The report as plain text, for the clipboard.
 *
 * @param {object[]} ports The ports, as portsRead() returns them.
 */
function reportText(ports) {
    const lines = []
    for (const port of ports) {
        lines.push(portTitle(port), "")
        for (const group of portReport(port)) {
            lines.push(group.title)
            const width = Math.max(...group.rows.map(([label]) => label.length))
            for (const [label, value] of group.rows) lines.push(`  ${label.padEnd(width)}  ${value}`)
            lines.push("")
        }
    }
    return lines.join("\n")
}

const htmlEscape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])

const REPORT_STYLE = `
:root { color-scheme: light dark; --rule: #d0d0d0; --label: #666; --group: #f2f2f2; }
@media (prefers-color-scheme: dark) { :root { --rule: #444; --label: #aaa; --group: #2a2a2a; } }
body { font: 13px -apple-system, sans-serif; margin: 16px; }
header { display: flex; gap: 8px; margin-bottom: 12px; }
h2 { font-size: 15px; margin: 20px 0 6px; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; vertical-align: top; padding: 4px 8px; border-bottom: 1px solid var(--rule); }
td.label { color: var(--label); width: 30%; }
tr.group th { background: var(--group); font-weight: 600; }
.raw td:last-child { font-family: ui-monospace, monospace; }
p.none { color: var(--label); }
`

/**
 * The report as an HTML page, with buttons that send messages to the Spoon.
 *
 * @param {object[]} ports The ports, as portsRead() returns them.
 */
function reportHtml(ports) {
    const send = (message) => `webkit.messageHandlers.${MESSAGE_HANDLER}.postMessage('${message}')`
    const sections = ports.map((port) => {
        const rows = portReport(port).map((group) =>
            `<tr class="group"><th colspan="2">${htmlEscape(group.title)}</th></tr>` +
            group.rows.map(([label, value]) =>
                `<tr${group.title === "Raw values" ? ' class="raw"' : ""}><td class="label">${htmlEscape(label)}</td><td>${htmlEscape(value)}</td></tr>`).join("")
        ).join("")
        return `<h2>${htmlEscape(portTitle(port))}</h2><table>${rows}</table>`
    })
    return `<!doctype html><html><head><meta charset="utf-8"><style>${REPORT_STYLE}</style></head><body>
<header><button onclick="${send("refresh")}">Refresh</button><button onclick="${send("copy")}">Copy as text</button></header>
${sections.join("") || '<p class="none">No USB-C cable is connected.</p>'}
</body></html>`
}

// MARK: - The report window

let reportWindow = null
// What the window shows: a port number, or "all".
let reportShown = null

function reportWindowClose() {
    if (!reportWindow) return
    const window = reportWindow
    reportWindow = null
    reportShown = null
    window.destroy()
}

/** The ports a report on `which` covers. */
const portsSelect = (ports, which) =>
    which === "all" ? ports.filter((p) => p.connected) : ports.filter((p) => p.number === which)

/**
 * Show the report window, or replace what it shows.
 *
 * @param {object[]} ports The ports, as portsRead() returns them.
 * @param {number|string} which A port number, or "all" for every connected port.
 */
function reportWindowShow(ports, which) {
    reportWindowClose()
    const selected = portsSelect(ports, which)
    const webview = hs.ui.webview()
        .onMessage(MESSAGE_HANDLER, (message) => {
            if (message === "refresh") {
                portsRead().then((fresh) => {
                    // The window may have been closed while ioreg ran.
                    if (reportShown === which) reportWindowShow(fresh, which)
                }).catch((e) => alert(e.message))
            } else if (message === "copy") {
                hs.pasteboard.writeString(reportText(selected))
                alert("Report copied")
            }
            return true
        })
        .loadHTML(reportHtml(selected))
    const screen = hs.screen.main().frame
    const w = Math.min(config.windowWidth, screen.w)
    const h = Math.min(config.windowHeight, screen.h)
    reportWindow = hs.ui.window({ x: screen.x + (screen.w - w) / 2, y: screen.y + (screen.h - h) / 2, w: w, h: h })
        .titled(true)
        .closable(true)
        .allowResize(true)
        .windowTitle(which === "all" ? "USB-C cables" : `USB-C port ${which}`)
        .webview(webview)
        // Closing the window only hides it; it is destroyed so that it does not keep the webview.
        .onHide(() => reportWindowClose())
        .show()
    reportShown = which
}

// MARK: - Functions

// The ports that portReader() offered, kept for the _cableReportShow() call that follows it, so
// that one report runs ioreg once. Taken, and cleared, by that call.
let portsJustRead = null

/**
 * Show the report on one USB-C port, or on all of them. Never prompts.
 *
 * @param {number|string} which A port number, or "all" for every connected port.
 * @returns {Promise<object[]|null>} The ports reported on, or null when there is no such port.
 */
function _cableReportShow(which) {
    const read = portsJustRead ? Promise.resolve(portsJustRead) : portsRead()
    portsJustRead = null
    return read.then((ports) => {
        const selected = portsSelect(ports, which)
        if (!selected.length) {
            alert(which === "all" ? "No USB-C cable is connected" : `No USB-C port ${which}`)
            return null
        }
        reportWindowShow(ports, which)
        return selected
    }).catch((e) => {
        alert(e.message)
        console.error(`[${SPOON_NAME}] ${e.message}`)
        return null
    })
}

/**
 * A reader of hs_interactive-gt that asks for a connected USB-C port, through its choice reader.
 * When more than one port is connected, the first row chooses all of them.
 *
 * @returns {Promise<number|string|undefined>} A port number, "all", or what the choice reader
 *          returns when it is cancelled. Undefined when nothing is connected, which
 *          hs_interactive-gt treats as a cancel.
 */
function portReader(context, parameter, snap) {
    const interactive = spoonRequired("hs_interactive-gt")
    return portsRead().then((ports) => {
        const connected = ports.filter((p) => p.connected)
        if (!connected.length) {
            alert("No USB-C cable is connected")
            return undefined
        }
        const choices = connected.map((port) => ({
            text: portTitle(port),
            subText: usageSummary(port),
            value: port.number
        }))
        if (connected.length > 1) {
            choices.unshift({ text: "All connected ports", subText: connected.map((p) => `port ${p.number}`).join(", "), value: "all" })
        }
        return Promise.resolve(interactive.readers.choice.prompted(context,
            Object.assign({ placeholder: "USB-C port" }, parameter, { choices: choices }), snap))
            .then((chosen) => {
                portsJustRead = typeof chosen === "number" || chosen === "all" ? ports : null
                return chosen
            })
    }).catch((e) => {
        alert(e.message)
        console.error(`[${SPOON_NAME}] ${e.message}`)
        return undefined
    })
}

let cableReportShowCreated = null

/**
 * The exported form of _cableReportShow(), which asks for the port when it is omitted. Created
 * on the first call rather than when the Spoon loads, because hs_interactive-gt may be loaded
 * after this Spoon's file is read.
 */
function cableReportShow(...args) {
    if (!cableReportShowCreated) {
        cableReportShowCreated = spoonRequired("hs_interactive-gt")
            .interactiveFunctionCreate(_cableReportShow, [{ name: "port", reader: portReader }])
    }
    return cableReportShowCreated(...args)
}

// MARK: - Hotkeys and lifecycle

let hotkeys = []

function hotkeysRelease() {
    for (const hotkey of hotkeys) hotkey.destroy()
    hotkeys = []
}

/**
 * Bind keys to the Spoon's functions. Only `cableReportShow` can be bound.
 *
 * @param {object} mapping `{cableReportShow: [modifiers, key]}`.
 */
function bindHotkeys(mapping) {
    const entries = Object.entries(mapping || {})
    for (const [name, binding] of entries) {
        if (name !== "cableReportShow") {
            throw new Error(`${SPOON_NAME}: bindHotkeys(): only cableReportShow can be bound, not ${name}`)
        }
        if (!Array.isArray(binding) || !Array.isArray(binding[0]) || typeof binding[1] !== "string") {
            throw new Error(`${SPOON_NAME}: bindHotkeys(): cableReportShow needs [modifiers, key], such as [["cmd", "ctrl", "alt"], "u"]`)
        }
    }
    hotkeysRelease()
    for (const [, [mods, key]] of entries) {
        const hotkey = hs.hotkey.bind(mods, key, () => cableReportShow(), null)
        if (hotkey) hotkeys.push(hotkey)
        else console.error(`[${SPOON_NAME}] could not bind ${mods.join("-")} ${key} to cableReportShow`)
    }
    return module.exports
}

function start() {
    // Checked here, so that a missing Spoon is reported when this one starts.
    spoonRequired("hs_interactive-gt")
    return module.exports
}

function stop() {
    hotkeysRelease()
    reportWindowClose()
    return module.exports
}

module.exports = {
    config,
    cableReportShow,
    portReader,
    portsRead,
    reportText,
    cableVdosDecode,
    bindHotkeys,
    start,
    stop
}

// hs.spoons.use()'s config option copies each of its properties onto this Spoon's object, as the
// Hammerspoon 2 Spoons guide describes. The settings live in config, so each one is also a
// property of the object that reads and writes config. No setting has the name of an exported
// function.
for (const name of Object.keys(config)) {
    Object.defineProperty(module.exports, name, {
        get: () => config[name],
        set: (value) => { config[name] = value },
        enumerable: true,
        configurable: true
    })
}
