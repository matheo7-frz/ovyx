package com.math0235.ovyx

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.ContentValues
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.IBinder
import android.provider.MediaStore
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/** Télécharge en arrière-plan, même si l'écran est éteint. */
class DownloadService : Service() {
    private val pool = Executors.newFixedThreadPool(2)
    private val running = AtomicInteger(0)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val cancelId = intent?.getStringExtra("cancel")
        if (cancelId != null) {
            Jobs.list.find { it.id == cancelId }?.let {
                it.cancelled = true
                YoutubeDL.getInstance().destroyProcessById(it.id)
            }
            return START_NOT_STICKY
        }
        val url = intent?.getStringExtra("url") ?: return START_NOT_STICKY
        val quality = intent.getStringExtra("quality") ?: "best"
        val lang = intent.getStringExtra("lang") ?: "fr"
        val job = Job(UUID.randomUUID().toString(), url, quality, lang)
        Jobs.list.add(0, job)
        Jobs.update(job)
        running.incrementAndGet()
        goForeground(job)
        pool.execute { run(job) }
        return START_NOT_STICKY
    }

    private fun notif(job: Job): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, OvyxApp.CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(job.title)
            .setContentText(job.status)
            .setProgress(1000, (job.progress * 1000).toInt(), job.state == "wait")
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .setContentIntent(open)
            .build()
    }

    private fun goForeground(job: Job) {
        val type = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
        ServiceCompat.startForeground(this, 1, notif(job), type)
    }

    // Langue du son : d'abord celle choisie, sinon le son par défaut du site
    private fun format(q: String, lang: String): String {
        val la = if (lang == "orig") "" else "[language^=$lang]"
        return when (q) {
            "best" -> if (la.isEmpty()) "bv*+ba/b" else "bv*+ba$la/bv*+ba/b"
            "mp3" -> if (la.isEmpty()) "ba/b" else "ba$la/ba/b"
            else -> (if (la.isEmpty()) "" else "bv*[height<=$q]+ba$la/") + "bv*[height<=$q]+ba/b[height<=$q]/bv*+ba/b"
        }
    }

    private fun run(job: Job) {
        val tmp = File(cacheDir, "dl/" + job.id).apply { mkdirs() }
        try {
            OvyxApp.ready.await()
            OvyxApp.initError?.let { throw Exception("Moteur non prêt : $it") }
            job.state = "run"; job.status = "Analyse du lien…"; Jobs.update(job)

            val req = YoutubeDLRequest(job.url)
            req.addOption("-f", format(job.quality, job.lang))
            req.addOption("-o", tmp.absolutePath + "/%(title).120B.%(ext)s")
            req.addOption("--no-playlist")
            req.addOption("--concurrent-fragments", "8")
            req.addOption("--retries", "10")
            req.addOption("--fragment-retries", "10")
            req.addOption("-S", "res,fps,acodec:aac")
            if (job.quality == "mp3") {
                req.addOption("-x"); req.addOption("--audio-format", "mp3"); req.addOption("--audio-quality", "0")
            } else {
                req.addOption("--merge-output-format", "mp4")
            }
            var lastPush = 0L
            YoutubeDL.getInstance().execute(req, job.id) { progress, _, line ->
                if (line.startsWith("[download] Destination:")) {
                    job.title = File(line.substringAfter("Destination:").trim()).nameWithoutExtension.substringBeforeLast(".f")
                }
                if (line.startsWith("[Merger]")) job.status = "Assemblage de l'image et du son…"
                else if (progress >= 0) job.status = "Téléchargement : ${progress.toInt()} %"
                job.progress = (progress.coerceIn(0f, 100f)) / 100f
                val now = System.currentTimeMillis()
                if (now - lastPush > 400) {
                    lastPush = now
                    Jobs.update(job)
                    NotificationManagerCompat.from(this).let { nm ->
                        try { nm.notify(1, notif(job)) } catch (_: SecurityException) {}
                    }
                }
            }
            val file = tmp.listFiles()?.filter { it.isFile && !it.name.endsWith(".part") }?.maxByOrNull { it.length() }
                ?: throw Exception("Aucun fichier reçu.")
            job.title = file.nameWithoutExtension
            job.status = "Enregistrement…"; Jobs.update(job)
            val size = file.length()
            job.uri = publish(file)
            job.state = "done"; job.progress = 1f
            job.status = "Terminé ✓  " + "%.1f Mo".format(size / 1048576.0)
        } catch (e: Exception) {
            if (job.cancelled) { job.state = "cancel"; job.status = "Annulé" }
            else {
                job.state = "error"
                val m = e.message ?: "erreur inconnue"
                job.status = when {
                    m.contains("DRM", true) -> "Vidéo protégée par DRM : impossible à télécharger."
                    m.contains("Unsupported URL") -> "Aucune vidéo trouvée à ce lien."
                    else -> "Erreur : " + m.lines().lastOrNull { it.contains("ERROR") }?.substringAfter("ERROR:")?.trim()?.take(160).orEmpty().ifEmpty { m.take(160) }
                }
            }
        } finally {
            tmp.deleteRecursively()
            Jobs.update(job)
            if (running.decrementAndGet() == 0) {
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
                stopSelf()
            }
        }
    }

    /** Copie le fichier dans Téléchargements/OVYX. */
    private fun publish(src: File): Uri? {
        val mime = if (src.extension == "mp3") "audio/mpeg" else if (src.extension == "webm") "video/webm" else "video/mp4"
        if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, src.name)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/OVYX")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: throw Exception("Enregistrement impossible.")
            contentResolver.openOutputStream(uri)!!.use { out -> src.inputStream().use { it.copyTo(out, 1 shl 20) } }
            values.clear(); values.put(MediaStore.Downloads.IS_PENDING, 0)
            contentResolver.update(uri, values, null, null)
            return uri
        }
        @Suppress("DEPRECATION")
        val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "OVYX").apply { mkdirs() }
        val dest = File(dir, src.name)
        src.copyTo(dest, overwrite = true)
        MediaScannerConnection.scanFile(this, arrayOf(dest.absolutePath), arrayOf(mime), null)
        return null
    }

    override fun onDestroy() {
        pool.shutdownNow()
        super.onDestroy()
    }
}
