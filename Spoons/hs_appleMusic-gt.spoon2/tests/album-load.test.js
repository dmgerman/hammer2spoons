// The first file of the album set: it makes Music play Kind of Blue, through this Spoon's own album
// playing, so that the tests after it run on an album and not on a playlist. Music's scripting
// cannot read a playlist from the catalogue, nor restart one after a stop (2026-12-01), while on an
// album it can read the track, and stop then play restarts the album.
//
// It replaces what Music was playing, which the user agreed to on 2026-12-01, and leaves Kind of
// Blue loaded: a playlist cannot be put back by script. Run the set with
//
//   tests/run tests/album-load.test.js tests/playback.test.js tests/playing.test.js

const { musicAsk, musicRunning, announce } = require("./music.js")

const KIND_OF_BLUE = { kind: "url", url: "https://music.apple.com/ca/album/kind-of-blue/268443092", label: "Miles Davis — Kind of Blue" }

module.exports = [
    {
        name: "Music plays Kind of Blue, for the album tests that follow",
        timeout: 60,
        run: async (t) => {
            if (!musicRunning()) t.assert.fail("Music is not running: open Music, then run the album set again")
            announce("Next: loading Kind of Blue for the album tests; Hammerspoon 2 may not respond for up to 25 s")
            t.spoon.entryPlay(KIND_OF_BLUE)
            const started = Date.now()
            let line = null
            while (Date.now() - started < 45000) {
                line = await musicAsk('return (get player state as text) & tab & (get album of current track)')
                const [state, album] = String(line).split("\t")
                if (state === "playing" && album === "Kind of Blue") return
                await t.wait(1)
            }
            t.assert.fail(`Music did not play Kind of Blue within 45 s: ${line}`)
        }
    }
]
