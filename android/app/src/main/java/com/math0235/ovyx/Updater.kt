package com.math0235.ovyx

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** Regarde sur GitHub Releases si une nouvelle version de l'APK est sortie. */
object Updater {
    const val REPO = "matheo7-frz/ovyx"

    data class Update(val version: String, val url: String)

    private fun ver(t: String) = t.trimStart('v', 'V').split(".").map { it.toIntOrNull() ?: 0 } + listOf(0, 0, 0)

    private fun newer(a: String, b: String): Boolean {
        val x = ver(a); val y = ver(b)
        for (i in 0 until 3) if (x[i] != y[i]) return x[i] > y[i]
        return false
    }

    /** À appeler hors du fil principal. */
    fun check(current: String): Update? = try {
        val con = URL("https://api.github.com/repos/$REPO/releases/latest").openConnection() as HttpURLConnection
        con.setRequestProperty("Accept", "application/vnd.github+json")
        con.connectTimeout = 8000; con.readTimeout = 8000
        val rel = JSONObject(con.inputStream.bufferedReader().readText())
        val tag = rel.optString("tag_name")
        if (!newer(tag, current)) null else {
            val assets = rel.optJSONArray("assets")
            var url = rel.optString("html_url")
            if (assets != null) for (i in 0 until assets.length()) {
                val a = assets.getJSONObject(i)
                if (a.optString("name") == "OVYX-Android.apk") url = a.optString("browser_download_url")
            }
            Update(tag.trimStart('v', 'V'), url)
        }
    } catch (_: Exception) { null }
}
