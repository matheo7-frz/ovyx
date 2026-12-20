package com.math0235.ovyx

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import java.util.concurrent.CountDownLatch
import kotlin.concurrent.thread

class OvyxApp : Application() {
    companion object {
        const val CHANNEL = "ovyx_downloads"
        val ready = CountDownLatch(1)
        @Volatile var initError: String? = null
    }

    override fun onCreate() {
        super.onCreate()
        if (Build.VERSION.SDK_INT >= 26) {
            val ch = NotificationChannel(CHANNEL, "Téléchargements", NotificationManager.IMPORTANCE_LOW)
            getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
        }
        thread {
            try {
                YoutubeDL.getInstance().init(this)
                FFmpeg.getInstance().init(this)
            } catch (e: Exception) {
                initError = e.message
            }
            ready.countDown()
            // Mise à jour de yt-dlp une fois par jour pour que les sites restent compatibles
            val prefs = getSharedPreferences("ovyx", MODE_PRIVATE)
            val last = prefs.getLong("ytdl_update", 0)
            if (initError == null && System.currentTimeMillis() - last > 86_400_000L) {
                try {
                    YoutubeDL.getInstance().updateYoutubeDL(this, YoutubeDL.UpdateChannel.STABLE)
                    prefs.edit().putLong("ytdl_update", System.currentTimeMillis()).apply()
                } catch (_: Exception) {}
            }
        }
    }
}
