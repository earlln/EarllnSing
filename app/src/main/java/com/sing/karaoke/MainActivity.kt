package com.sing.karaoke

import com.sing.karaoke.update.AppUpdater
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * 앱 화면은 assets/web 의 HTML/JS 로 만들어져 있고, 이 액티비티는
 *  - WebView 로 화면을 띄우고 (https://appassets.androidplatform.net 주소로 제공해 유튜브 임베드가 정상 동작)
 *  - 유튜브 앱의 [공유] 로 받은 링크를 화면에 전달하고
 *  - 가사/영상 정보 요청, 파일 저장, 화면 켜짐 유지, 전체 화면 같은 네이티브 기능을 제공한다.
 *
 * 네이티브 기능은 addWebMessageListener 로 앱 자신의 페이지(메인 프레임)에만 노출한다.
 * (유튜브 iframe 안의 코드는 이 기능에 접근할 수 없다)
 */
/** 새 버전을 찾는 GitHub 저장소 (Releases 의 APK) */
private const val UPDATE_REPO = "earlln/EarllnSing"

class MainActivity : Activity() {

    private lateinit var webView: WebView
    private lateinit var root: FrameLayout
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newCachedThreadPool()

    private var pageReady = false
    private var pendingShare: String? = null
    private var immersive = false

    private var replyProxy: JavaScriptReplyProxy? = null
    private var pendingSaveContent: String? = null
    private var pendingSaveId: String? = null
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        root = FrameLayout(this)
        root.setBackgroundColor(0xFF0B0B1A.toInt())
        webView = WebView(this)
        webView.setBackgroundColor(0xFF0B0B1A.toInt())
        root.addView(webView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        AppUpdater.checkOnLaunch(this, UPDATE_REPO) // 새 버전 확인 (GitHub Releases)

        // 상태바/내비게이션바 영역만큼 여백 (전체 화면 재생 중에는 여백 없음)
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            if (immersive) v.setPadding(0, 0, 0, 0) else v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            setSupportMultipleWindows(false)
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                assetLoader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (url.host == APP_HOST) return false
                // 유튜브 로고 클릭 등으로 앱 화면이 다른 사이트로 바뀌지 않도록 외부 앱으로 연다
                if (request.isForMainFrame) {
                    openExternal(url.toString())
                    return true
                }
                return false
            }

            override fun onPageFinished(view: WebView, url: String) {
                pageReady = true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                Log.d("SingWeb", "${m.message()} (${m.sourceId()}:${m.lineNumber()})")
                return true
            }

            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = callback
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }
                return try {
                    @Suppress("DEPRECATION")
                    startActivityForResult(Intent.createChooser(intent, "백업 파일 선택"), REQ_OPEN_FILE)
                    true
                } catch (e: ActivityNotFoundException) {
                    fileChooserCallback = null
                    false
                }
            }
        }

        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(webView, "SingNative", setOf("https://$APP_HOST")) { _, message, _, isMainFrame, proxy ->
                if (isMainFrame) handleMessage(message, proxy)
            }
        } else {
            Toast.makeText(this, "Android System WebView를 업데이트해 주세요", Toast.LENGTH_LONG).show()
        }

        handleIntent(intent)
        webView.loadUrl("https://$APP_HOST/assets/web/index.html")
    }

    // ---------- 웹 → 네이티브 메시지 ----------
    private fun handleMessage(message: WebMessageCompat, proxy: JavaScriptReplyProxy) {
        replyProxy = proxy
        val data = try { JSONObject(message.data ?: return) } catch (e: Exception) { return }
        val id = data.optString("id")
        when (data.optString("type")) {
            "ready" -> {
                pendingShare?.let { deliverShare(it) }
                pendingShare = null
            }
            "httpGet" -> httpGet(id, data.optString("url"))
            "openExternal" -> openExternal(data.optString("url"))
            "saveFile" -> saveFile(id, data.optString("name"), data.optString("content"))
            "readClipboard" -> reply(id, true, readClipboard())
            "keepScreenOn" -> setKeepScreenOn(data.optBoolean("on"))
            "immersive" -> applyImmersive(data.optBoolean("on"))
            "statusBar" -> {
                val light = data.optBoolean("light")
                val c = WindowCompat.getInsetsController(window, window.decorView)
                c.isAppearanceLightStatusBars = light
                c.isAppearanceLightNavigationBars = light
                val bg = if (light) 0xFFF6F6FB.toInt() else 0xFF0B0B1A.toInt()
                root.setBackgroundColor(bg)
                webView.setBackgroundColor(bg)
                @Suppress("DEPRECATION")
                window.navigationBarColor = bg
            }
            "landscape" -> {
                requestedOrientation =
                    if (data.optBoolean("on")) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }
    }

    private fun reply(id: String, ok: Boolean, body: String?) {
        if (id.isEmpty()) return
        val msg = JSONObject().put("id", id).put("ok", ok).put("body", body ?: "").toString()
        main.post { try { replyProxy?.postMessage(msg) } catch (e: Exception) { Log.w(TAG, "reply failed", e) } }
    }

    private fun httpGet(id: String, url: String) {
        val uri = Uri.parse(url)
        if (uri.scheme != "https" || uri.host !in ALLOWED_HOSTS) {
            reply(id, false, "허용되지 않은 주소입니다")
            return
        }
        io.execute {
            try {
                val conn = URL(url).openConnection() as HttpURLConnection
                conn.connectTimeout = 10000
                conn.readTimeout = 15000
                conn.setRequestProperty("User-Agent", "EarllnSing/${BuildConfig.VERSION_NAME} (Android)")
                conn.setRequestProperty("Accept", "application/json")
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                conn.disconnect()
                if (code in 200..299) reply(id, true, body) else reply(id, false, "HTTP $code")
            } catch (e: Exception) {
                reply(id, false, e.message ?: "네트워크 오류")
            }
        }
    }

    private fun openExternal(url: String) {
        val uri = Uri.parse(url)
        if (uri.scheme != "https" && uri.scheme != "http") return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (e: ActivityNotFoundException) {
            Toast.makeText(this, "열 수 있는 앱이 없습니다", Toast.LENGTH_SHORT).show()
        }
    }

    private fun readClipboard(): String {
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = cm.primaryClip ?: return ""
        if (clip.itemCount == 0) return ""
        return clip.getItemAt(0).coerceToText(this)?.toString() ?: ""
    }

    private fun saveFile(id: String, name: String, content: String) {
        pendingSaveContent = content
        pendingSaveId = id
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "application/json"
            putExtra(Intent.EXTRA_TITLE, name.ifBlank { "sing-backup.json" })
        }
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(intent, REQ_SAVE_FILE)
        } catch (e: ActivityNotFoundException) {
            reply(id, false, "파일 저장 화면을 열 수 없습니다")
        }
    }

    private fun setKeepScreenOn(on: Boolean) {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private fun applyImmersive(on: Boolean) {
        immersive = on
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        if (on) {
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
        ViewCompat.requestApplyInsets(root)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        when (requestCode) {
            REQ_OPEN_FILE -> {
                val uri = if (resultCode == RESULT_OK) data?.data else null
                fileChooserCallback?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
                fileChooserCallback = null
            }
            REQ_SAVE_FILE -> {
                val id = pendingSaveId ?: ""
                val content = pendingSaveContent
                pendingSaveId = null
                pendingSaveContent = null
                val uri = data?.data
                if (resultCode != RESULT_OK || uri == null || content == null) {
                    reply(id, false, "취소했습니다")
                    return
                }
                try {
                    contentResolver.openOutputStream(uri, "wt")?.use { it.write(content.toByteArray(Charsets.UTF_8)) }
                    Toast.makeText(this, "백업 파일을 저장했습니다", Toast.LENGTH_SHORT).show()
                    reply(id, true, "")
                } catch (e: Exception) {
                    Toast.makeText(this, "저장 실패: ${e.message}", Toast.LENGTH_LONG).show()
                    reply(id, false, e.message)
                }
            }
        }
    }

    // ---------- 공유받은 링크 ----------
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND) return
        val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return
        if (pageReady && replyProxy != null) deliverShare(text) else pendingShare = text
    }

    private fun deliverShare(text: String) {
        webView.evaluateJavascript("window.singOnShared && window.singOnShared(${JSONObject.quote(text)})", null)
    }

    // ---------- 뒤로가기 ----------
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        webView.evaluateJavascript("(window.singHandleBack && window.singHandleBack()) === true") { result ->
            if (result != "true") {
                @Suppress("DEPRECATION")
                super.onBackPressed()
            }
        }
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        AppUpdater.onResume(this) // '설치 허용' 설정에서 돌아오면 이어서 설치
        if (immersive) applyImmersive(true)
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        io.shutdownNow()
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.destroy()
        super.onDestroy()
    }

    companion object {
        private const val TAG = "Sing"
        private const val APP_HOST = "appassets.androidplatform.net"
        private val ALLOWED_HOSTS = setOf("www.youtube.com", "youtube.com", "api.manana.kr")
        private const val REQ_OPEN_FILE = 1001
        private const val REQ_SAVE_FILE = 1002
    }
}
