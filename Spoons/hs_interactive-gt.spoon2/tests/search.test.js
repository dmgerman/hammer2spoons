// Tests of the search in a chooser, as the readme describes it under "Searching a chooser":
// tokens combined with and, regular expressions, quoted literals and fields. They call
// choicesFilterCreate() and placeholderFieldsAdd() directly, and open no chooser.

const ROWS = [
    { text: "Google Chrome — Inbox (3) - Gmail", subText: "Google Chrome · Built-in", app: "Google Chrome", title: "Inbox (3) - Gmail" },
    { text: "kitty — vim mail.txt", subText: "kitty · DELL", app: "kitty", title: "vim mail.txt" },
    { text: "Emacs — c++ notes", subText: "Emacs · DELL", app: "Emacs", title: "c++ notes" },
    { text: "Safari — https://example.com", subText: "Safari · Built-in", app: "Safari", title: "https://example.com" }
]

const FIELDS = {
    a: { name: "application", text: (row) => row.app },
    t: { name: "title", text: (row) => row.title }
}

// The applications of the rows that match `query`.
function matched(t, query, options) {
    const filter = t.spoon.choicesFilterCreate(ROWS, options || { searchSubText: true, fields: FIELDS })
    return filter(query).map((row) => row.app).join(",")
}

module.exports = [
    {
        name: "an empty query, or one of spaces, matches every row",
        run: (t) => {
            t.assert.equal(matched(t, ""), "Google Chrome,kitty,Emacs,Safari", "empty")
            t.assert.equal(matched(t, "   "), "Google Chrome,kitty,Emacs,Safari", "spaces")
        }
    },
    {
        name: "each token must match, in any order, ignoring case",
        run: (t) => {
            t.assert.equal(matched(t, "mail chrome"), "Google Chrome", "mail chrome")
            t.assert.equal(matched(t, "CHROME"), "Google Chrome", "CHROME")
            t.assert.equal(matched(t, "dell vim"), "kitty", "dell vim, one token in subText")
        }
    },
    {
        name: "a token is a regular expression, and an invalid one matches as literal text",
        run: (t) => {
            t.assert.equal(matched(t, "^kit"), "kitty", "^kit")
            t.assert.equal(matched(t, "(3"), "Google Chrome", "(3")
            t.assert.equal(matched(t, "c++"), "Emacs", "c++")
        }
    },
    {
        name: "a quoted token is literal text, may contain spaces, and an unclosed quote takes the rest",
        run: (t) => {
            t.assert.equal(matched(t, '"c++ notes"'), "Emacs", "quoted with a space")
            t.assert.equal(matched(t, '"(3)'), "Google Chrome", "unclosed")
            t.assert.equal(matched(t, '"^kit"'), "", "a quoted ^ is a character")
        }
    },
    {
        name: "a quoted token decodes JavaScript's string escapes",
        run: (t) => {
            const rows = [{ text: 'say "hi"' }, { text: "back\\slash" }, { text: "plain" }]
            const filter = t.spoon.choicesFilterCreate(rows)
            t.assert.equal(filter('"\\"hi\\""').map((r) => r.text).join("|"), 'say "hi"', 'escaped quotes')
            t.assert.equal(filter('"k\\\\s"').map((r) => r.text).join("|"), "back\\slash", "escaped backslash")
            t.assert.equal(filter('"\\x70lain"').map((r) => r.text).join("|"), "plain", "\\x70 is p")
        }
    },
    {
        name: "a field prefix limits a token to that field, and an undeclared prefix is part of the token",
        run: (t) => {
            t.assert.equal(matched(t, "a:chrome"), "Google Chrome", "a:chrome")
            t.assert.equal(matched(t, 'a:"Google Chrome" t:inbox'), "Google Chrome", "quoted field")
            t.assert.equal(matched(t, "t:vim"), "kitty", "t:vim")
            t.assert.equal(matched(t, "a:vim"), "", "a:vim, which is only in a title")
            t.assert.equal(matched(t, "https://example"), "Safari", "https: is not a field")
            t.assert.equal(matched(t, "x:foo"), "", "x: is not declared")
        }
    },
    {
        name: "without searchSubText, a token without a prefix matches only the text",
        run: (t) => {
            t.assert.equal(matched(t, "dell", { fields: FIELDS }), "", "dell is only in subText")
            t.assert.equal(matched(t, "dell", { searchSubText: true, fields: FIELDS }), "kitty,Emacs", "with searchSubText")
        }
    },
    {
        name: "rows given as a function are read for every query",
        run: (t) => {
            const rows = [{ text: "one" }]
            const filter = t.spoon.choicesFilterCreate(() => rows)
            t.assert.equal(filter("").length, 1, "before")
            rows.push({ text: "two" })
            t.assert.equal(filter("t").map((r) => r.text).join(","), "two", "after a row was added")
        }
    },
    {
        name: "placeholderFieldsAdd() lists the prefixes after the placeholder",
        run: (t) => {
            t.assert.equal(t.spoon.placeholderFieldsAdd("Window", FIELDS), "Window (a: application, t: title)", "with fields")
            t.assert.equal(t.spoon.placeholderFieldsAdd("Window"), "Window", "without fields")
        }
    }
]
