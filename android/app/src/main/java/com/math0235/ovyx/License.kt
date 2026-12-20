package com.math0235.ovyx

import android.annotation.SuppressLint
import android.content.Context
import android.provider.Settings
import java.security.MessageDigest
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.util.UUID

/** Clé d'accès liée au compte Discord créé sur le site OVYX. */
object License {
    const val API = "https://ctlpisttwjiyfygfsiqm.supabase.co/functions/v1/license"
    const val SITE = "https://matheo7-frz.github.io/ovyx"
    private const val GRACE = 3 * 86_400_000L

    data class Result(val ok: Boolean, val mode: String, val days: Int = 0, val name: String? = null, val error: String? = null, val owner: Boolean = false)

    private fun prefs(c: Context) = c.getSharedPreferences("ovyx", Context.MODE_PRIVATE)

    private fun installId(c: Context): String {
        val p = prefs(c)
        return p.getString("install_id", null) ?: UUID.randomUUID().toString().also { p.edit().putString("install_id", it).apply() }
    }

    @SuppressLint("HardwareIds")
    private fun deviceId(c: Context): String {
        val raw = Settings.Secure.getString(c.contentResolver, Settings.Secure.ANDROID_ID) ?: return ""
        return MessageDigest.getInstance("SHA-256").digest(("ovyx-android|" + raw).toByteArray())
            .joinToString("") { "%02x".format(it) }
    }

    fun savedKey(c: Context): String? = prefs(c).getString("key", null)

    fun clear(c: Context) = prefs(c).edit().remove("key").remove("last_ok").remove("last_mode").apply()

    /** À appeler hors du fil principal. */
    fun check(c: Context, keyIn: String? = null): Result {
        val key = (keyIn ?: savedKey(c) ?: "").trim().uppercase()
        if (key.isEmpty()) return Result(false, "nokey")
        return try {
            val con = URL(API).openConnection() as HttpURLConnection
            con.requestMethod = "POST"
            con.connectTimeout = 10_000
            con.readTimeout = 10_000
            con.doOutput = true
            con.setRequestProperty("Content-Type", "application/json")
            val body = JSONObject().put("action", "check").put("key", key).put("install_id", installId(c))
                .put("device_id", deviceId(c)).put("product", "android")
            con.outputStream.use { it.write(body.toString().toByteArray()) }
            val r = JSONObject(con.inputStream.bufferedReader().readText())
            val res = if (r.optBoolean("valid")) {
                val exp = try { Instant.parse(r.getString("expires_at")).toEpochMilli() } catch (_: Exception) { 0L }
                val days = (((exp - System.currentTimeMillis()) / 86_400_000L) + 1).toInt().coerceAtLeast(0)
                Result(true, if (r.optString("plan") == "pro") "pro" else "trial", days, r.optString("name", null), owner = r.optBoolean("owner"))
            } else {
                Result(false, if (r.optString("error") == "expired") "expired" else "nokey", error = r.optString("message", "Clé invalide."))
            }
            if (res.mode != "nokey") {
                prefs(c).edit().putString("key", key).putString("last_mode", res.mode).putInt("last_days", res.days)
                    .apply { if (res.ok) putLong("last_ok", System.currentTimeMillis()) }.apply()
            }
            res
        } catch (e: Exception) {
            val p = prefs(c)
            if (keyIn == null && System.currentTimeMillis() - p.getLong("last_ok", 0) < GRACE) {
                Result(true, p.getString("last_mode", "trial")!!, p.getInt("last_days", 0))
            } else Result(false, "offline", error = "Impossible de joindre le serveur OVYX.")
        }
    }
}
