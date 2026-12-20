package com.math0235.ovyx

import android.Manifest
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.Html
import android.view.LayoutInflater
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.*
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity() {
    private val qualities = listOf(
        "Meilleure qualité (jusqu'à 4K)" to "best", "2160p · 4K" to "2160", "1440p · 2K" to "1440",
        "1080p · Full HD" to "1080", "720p · HD" to "720", "480p" to "480"
    )
    private val formats = listOf("🎬 Vidéo (MP4)" to "mp4", "🎵 Musique (MP3)" to "mp3")
    private val langs = listOf("🇫🇷 Français" to "fr", "🇬🇧 English" to "en", "🌐 Original" to "orig")
    private val cards = mutableMapOf<String, View>()
    private var unlocked = false
    private lateinit var url: EditText
    private val listener: (Job) -> Unit = { refresh(it) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        findViewById<TextView>(R.id.brand).text =
            Html.fromHtml("OV<font color='#FF1E50'>YX</font>", Html.FROM_HTML_MODE_LEGACY)
        url = findViewById(R.id.url)

        val prefs = getSharedPreferences("ovyx", MODE_PRIVATE)
        fun setup(id: Int, items: List<Pair<String, String>>, key: String?): Spinner {
            val sp = findViewById<Spinner>(id)
            sp.adapter = object : ArrayAdapter<String>(this, android.R.layout.simple_spinner_dropdown_item, items.map { it.first }) {
                override fun getView(p: Int, v: View?, parent: android.view.ViewGroup) =
                    super.getView(p, v, parent).also { (it as TextView).setTextColor(Color.WHITE); it.setPadding(24, 0, 0, 0) }
                override fun getDropDownView(p: Int, v: View?, parent: android.view.ViewGroup) =
                    super.getDropDownView(p, v, parent).also { (it as TextView).setTextColor(Color.WHITE) }
            }
            if (key != null) {
                sp.setSelection(items.indexOfFirst { it.second == prefs.getString(key, items[0].second) }.coerceAtLeast(0))
                sp.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
                    override fun onItemSelected(a: AdapterView<*>?, v: View?, pos: Int, id: Long) {
                        prefs.edit().putString(key, items[pos].second).apply()
                        if (key == "fmt") findViewById<Spinner>(R.id.quality).isEnabled = items[pos].second == "mp4"
                    }
                    override fun onNothingSelected(a: AdapterView<*>?) {}
                }
            }
            return sp
        }
        setup(R.id.quality, qualities, null)
        setup(R.id.format, formats, "fmt")
        setup(R.id.lang, langs, "lang")

        val site = { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(License.SITE + "/compte.html"))) }
        findViewById<Button>(R.id.btnSite).setOnClickListener { site() }
        findViewById<TextView>(R.id.account).setOnClickListener { site() }
        findViewById<Button>(R.id.btnActivate).setOnClickListener { activate() }
        findViewById<TextView>(R.id.changeKey).setOnClickListener { License.clear(this); show(License.Result(false, "nokey")) }
        findViewById<Button>(R.id.btnPaste).setOnClickListener { url.setText(clip()) }
        findViewById<Button>(R.id.btnGo).setOnClickListener { add() }
        url.setOnEditorActionListener { _, id, _ -> if (id == EditorInfo.IME_ACTION_GO) { add(); true } else false }

        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
        if (Build.VERSION.SDK_INT < 29 && ContextCompat.checkSelfPermission(this, Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE), 2)
        }

        show(if (License.savedKey(this) != null) License.Result(true, "trial") else License.Result(false, "nokey"), quiet = true)
        thread { val r = License.check(this); runOnUiThread { show(r) } }
        thread {
            val cur = packageManager.getPackageInfo(packageName, 0).versionName ?: "0"
            Updater.check(cur)?.let { u -> runOnUiThread {
                val b = findViewById<TextView>(R.id.update)
                b.text = "⬆ Mise à jour ${u.version}"
                b.visibility = View.VISIBLE
                b.setOnClickListener { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(u.url))) }
            } }
        }
        Jobs.list.forEach { refresh(it) }
        handleShare(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleShare(intent)
    }

    // Signal « en ligne » toutes les 10 minutes quand l'appli est ouverte (compteurs du site)
    private val pinger = android.os.Handler(android.os.Looper.getMainLooper())
    private val ping: Runnable = object : Runnable {
        override fun run() {
            if (License.savedKey(this@MainActivity) != null) thread { License.check(this@MainActivity) }
            pinger.postDelayed(this, 10 * 60 * 1000L)
        }
    }

    override fun onStart() { super.onStart(); Jobs.listen(listener); pinger.postDelayed(ping, 10 * 60 * 1000L) }
    override fun onStop() { Jobs.unlisten(listener); pinger.removeCallbacks(ping); super.onStop() }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && url.text.isEmpty()) clip().takeIf { it.startsWith("http") }?.let { url.setText(it) }
    }

    private fun clip(): String {
        val cm = getSystemService(ClipboardManager::class.java)
        return cm.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString()?.trim().orEmpty()
    }

    private fun handleShare(i: Intent?) {
        if (i?.action != Intent.ACTION_SEND) return
        val text = i.getStringExtra(Intent.EXTRA_TEXT) ?: return
        val link = Regex("https?://\\S+").find(text)?.value ?: return
        url.setText(link)
        if (unlocked) add()
    }

    private fun activate() {
        val k = findViewById<EditText>(R.id.keyInput).text.toString().trim()
        if (k.isEmpty()) return
        val msg = findViewById<TextView>(R.id.keyMsg)
        msg.setTextColor(getColor(R.color.dim)); msg.text = "Vérification…"
        thread { val r = License.check(this, k); runOnUiThread { show(r) } }
    }

    private fun show(r: License.Result, quiet: Boolean = false) {
        unlocked = r.ok
        val lic = findViewById<TextView>(R.id.lic)
        findViewById<View>(R.id.lock).visibility = if (r.ok) View.GONE else View.VISIBLE
        findViewById<View>(R.id.main).visibility = if (r.ok) View.VISIBLE else View.GONE
        if (r.ok) {
            if (quiet) { lic.text = ""; return }
            if (r.owner) { lic.text = "👑 Créateur"; lic.setTextColor(Color.parseColor("#FFD36B")) }
            else if (r.mode == "pro") { lic.text = "⭐ Premium"; lic.setTextColor(Color.parseColor("#FFD36B")) }
            else { lic.text = "🎁 Essai : ${r.days} j"; lic.setTextColor(getColor(R.color.cyan)) }
            if (url.text.isNotEmpty() && intent?.action == Intent.ACTION_SEND) { add(); intent = Intent() }
        } else {
            lic.text = ""
            if (r.mode == "expired") {
                findViewById<TextView>(R.id.lockTitle).text = "Ton accès est terminé"
                findViewById<TextView>(R.id.lockText).text = "Ton mois gratuit ou ton abonnement est fini. Abonne-toi sur le site pour continuer."
            }
            val msg = findViewById<TextView>(R.id.keyMsg)
            msg.setTextColor(getColor(R.color.red))
            msg.text = r.error ?: ""
        }
    }

    private fun add() {
        if (!unlocked) return
        val u = url.text.toString().trim()
        if (!u.startsWith("http")) { Toast.makeText(this, "Colle un lien de vidéo", Toast.LENGTH_SHORT).show(); return }
        val q = qualities[findViewById<Spinner>(R.id.quality).selectedItemPosition].second
        val f = formats[findViewById<Spinner>(R.id.format).selectedItemPosition].second
        val l = langs[findViewById<Spinner>(R.id.lang).selectedItemPosition].second
        val i = Intent(this, DownloadService::class.java).putExtra("url", u)
            .putExtra("quality", if (f == "mp3") "mp3" else q).putExtra("lang", l)
        ContextCompat.startForegroundService(this, i)
        url.setText("")
    }

    private fun refresh(j: Job) {
        val box = findViewById<LinearLayout>(R.id.jobs)
        findViewById<View>(R.id.empty).visibility = View.GONE
        val v = cards.getOrPut(j.id) {
            LayoutInflater.from(this).inflate(R.layout.item_job, box, false).also { box.addView(it, 0) }
        }
        v.findViewById<TextView>(R.id.title).text = j.title
        v.findViewById<ProgressBar>(R.id.bar).progress = (j.progress * 1000).toInt()
        val st = v.findViewById<TextView>(R.id.status)
        st.text = j.status
        st.setTextColor(getColor(when (j.state) { "done" -> R.color.green; "error" -> R.color.red; else -> R.color.dim }))
        val act = v.findViewById<TextView>(R.id.action)
        when (j.state) {
            "wait", "run" -> { act.text = "Annuler"; act.setOnClickListener {
                startService(Intent(this, DownloadService::class.java).putExtra("cancel", j.id)) } }
            "done" -> { act.text = if (j.uri != null) "Ouvrir" else ""; act.setOnClickListener {
                j.uri?.let { u -> try { startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(u, contentResolver.getType(u))
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)) } catch (_: Exception) {} } } }
            else -> { act.text = "Retirer"; act.setOnClickListener { box.removeView(v); cards.remove(j.id); Jobs.list.remove(j) } }
        }
    }
}
