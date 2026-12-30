package com.beavernotes.beaver_notes

import android.os.Bundle
import android.view.ViewGroup
import android.widget.LinearLayout
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updateLayoutParams

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    WindowCompat.setDecorFitsSystemWindows(window, false)
    // Android 15+ (targetSdk 35+) ignores windowSoftInputMode="adjustResize"
    // for edge-to-edge windows: the IME overlays the window instead of
    // shrinking it. Mirror the IME height onto the content's bottom margin so
    // the webview (and window.visualViewport in JS) shrinks with the keyboard.
    val content = window.decorView.findViewById<ViewGroup>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { _, insets ->
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      val nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
      val lp = content.layoutParams
      // Nav bar is inside the IME frame when it shows; lift content above it.
      (lp as ViewGroup.MarginLayoutParams).bottomMargin =
        if (ime > nav) ime - nav else 0
      content.layoutParams = lp
      insets
    }
  }
}
