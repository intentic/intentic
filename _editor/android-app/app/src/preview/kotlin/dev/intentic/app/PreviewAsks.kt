package dev.intentic.app

import org.json.JSONArray
import org.json.JSONObject

/**
 * Cards a turn waits on, each as the sandbox sends it, for [PreviewConversation]'s `--es card <name>`: the core reads and
 * words them, so the picture is of the whole way from the wire. `unknown` is of a kind no build of the app has heard of.
 */
internal object PreviewAsks {
    private val CARDS = mapOf(
        "payment" to """{"paymentOffer": {"requestId": "p", "status": "pending", "offer": {"url": "https://api.maps.dev/v1/route",
            "description": "One route between two addresses.", "payTo": "0x5aeda56215b167893e80b4fe645ba6d5bab767de", "network": "eip155:8453",
            "asset": "0x1", "assetName": "USDC", "amountUsd": "0.02", "spentTodayUsd": "0.10", "dailyCapUsd": "5", "why": "It knows about the road closures."}}}""",
        "purchase" to """{"cardOffer": {"requestId": "b", "status": "pending", "offer": {"merchantUrl": "https://shop.example/cart/renewal",
            "merchantHost": "shop.example", "rail": "link", "amount": "23.40", "amountMinor": 2340, "currency": "eur", "limit": "24.57",
            "why": "The domain runs out on Friday, and the site goes with it."}}}""",
        "connect" to """{"capabilityOffer": {"requestId": "c", "status": "pending", "offer": {"entry": "notion", "name": "Notion", "why": "The spec of this feature is a Notion page."}}}""",
        "connecting" to """{"capabilityOffer": {"requestId": "c", "status": "accepted", "offer": {"entry": "notion", "name": "Notion", "why": "The spec of this feature is a Notion page."}}}""",
        "credential" to """{"credentialOffer": {"requestId": "r", "status": "pending", "offer": {"subject": "DATABASE_URL", "kind": "secret", "lane": "shell",
            "detail": "psql ${'$'}DATABASE_URL -f migrations/0042_soft_deletes.sql", "why": "The migration has to run against staging.", "approvers": ["ada@example.com"], "scope": "use"}}}""",
        "browser" to """{"browserHelp": {"requestId": "h", "status": "pending", "account": "github.com", "message": "Solve the captcha, then say it is done.", "session": "web"}}""",
        "child" to """{"permission": {"requestId": "s", "status": "pending", "toolName": "spawn", "outside": "a web page (example.com)",
            "child": {"move": "spawn", "provider": "claude", "model": "claude-opus-5-6", "effort": "high", "account": "work", "on": "gpu-box", "task": "Port the parser to the new grammar",
            "message": "## Goal\n\nPort `parser.ts` to the grammar in `grammar.md`, and keep every test."}}}""",
        "edit" to """{"tools": [{"id": "t1", "name": "Edit", "category": "edit", "status": "pending", "content": [{"type": "diff", "path": "src/users.ts",
            "oldText": "export const users = () =>\n    db.select().from(table);\n", "newText": "export const users = () =>\n    db.select().from(table).where(isNull(table.deletedAt));\n"}]}],
            "permission": {"requestId": "e", "status": "pending", "toolName": "Edit", "title": "Edit src/users.ts", "call": "t1", "path": "src/users.ts"}}""",
        "unknown" to """{"hologramAsk": {"requestId": "x", "status": "pending", "title": "Stand the model on your desk?", "message": "It is 40 cm tall and turns once a minute."}}""",
    )

    /** The conversation of one row that asks [name]. */
    fun rows(name: String): String = JSONArray().apply {
        put(JSONObject("""{"role": "user", "text": "Make retired users disappear from the admin."}"""))
        put(JSONObject(CARDS.getValue(name)).put("role", "assistant").put("text", "I need one thing from you first."))
    }.toString()
}
