// Gives the copy under test a fake hs.streamdeck and hs.power before it starts, so that it sees only
// the decks a test connects, and puts the real ones back once it has stopped. The user's own
// hs_streamdeckMenus-gt keeps the real deck throughout.

const fake = require("./fakedeck.js")

module.exports = {
    setup() {
        fake.install()
    },
    teardown() {
        fake.uninstall()
    }
}
