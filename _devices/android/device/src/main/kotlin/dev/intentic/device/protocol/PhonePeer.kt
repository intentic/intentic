package dev.intentic.device.protocol

import dev.intentic.device.policy.ScopeStore
import dev.intentic.device.rules.PhoneRules
import org.json.JSONObject

/**
 * The production [PhoneHandler]: facts from the phone, switches into the store, MCP into the server, and the rules to
 * whoever holds them. A build that holds none answers `setRules` and `signals` as an app from before them would: the
 * sandbox only asks an app that lists the feature, and must never be told "ok" for rules nobody keeps.
 */
class PhonePeer(
    private val facts: () -> JSONObject,
    private val scopes: ScopeStore,
    private val mcp: McpServer,
    private val rules: PhoneRules? = null,
) : PhoneHandler {
    override fun describe(): JSONObject = facts()

    override fun setScopes(params: JSONObject): JSONObject {
        scopes.update(params)
        return JSONObject().put("ok", true)
    }

    override fun ping(): JSONObject = JSONObject().put("ok", true)

    override fun mcp(message: Any?): Any = mcp.handle(message)

    override fun setRules(params: JSONObject): JSONObject {
        held(PhoneWire.Method.SET_RULES).setRules(params)
        return JSONObject().put("ok", true)
    }

    override fun signals(params: JSONObject): JSONObject = held(PhoneWire.Method.SIGNALS).signals(params)

    private fun held(method: String): PhoneRules =
        rules ?: throw RpcError(PhoneWire.Error.METHOD_NOT_FOUND, "method \"$method\" is not supported: this build of the app holds no rules")
}
