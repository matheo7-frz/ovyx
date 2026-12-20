package com.math0235.ovyx

import android.net.Uri
import android.os.Handler
import android.os.Looper

class Job(val id: String, val url: String, val quality: String, val lang: String = "fr") {
    @Volatile var title: String = url
    @Volatile var status: String = "En attente…"
    @Volatile var progress: Float = 0f
    @Volatile var state: String = "wait"   // wait, run, done, error, cancel
    @Volatile var uri: Uri? = null
    @Volatile var cancelled = false
}

/** Liste des téléchargements partagée entre le service et l'écran. */
object Jobs {
    val list = mutableListOf<Job>()
    private val listeners = mutableListOf<(Job) -> Unit>()
    private val main = Handler(Looper.getMainLooper())

    fun listen(l: (Job) -> Unit) { listeners.add(l) }
    fun unlisten(l: (Job) -> Unit) { listeners.remove(l) }
    fun update(j: Job) = main.post { listeners.toList().forEach { it(j) } }
}
