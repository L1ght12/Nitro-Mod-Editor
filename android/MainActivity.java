package com.modtools.npceditor;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.IOException;
import java.io.OutputStream;

public final class MainActivity extends Activity {
    private static final int PICK_ROM = 101;
    private static final int SAVE_MOD = 102;
    private WebView web;
    private ValueCallback<Uri[]> romCallback;
    private byte[] pendingPack;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.rgb(19, 27, 24));
        getWindow().setNavigationBarColor(Color.rgb(19, 27, 24));
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(19, 27, 24));
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(true);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (romCallback != null) romCallback.onReceiveValue(null);
                romCallback = callback;
                Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("*/*");
                try {
                    startActivityForResult(pick, PICK_ROM);
                } catch (ActivityNotFoundException error) {
                    romCallback = null;
                    callback.onReceiveValue(null);
                }
                return true;
            }
        });
        web.addJavascriptInterface(new PackWriter(), "AndroidEditor");
        setContentView(web);
        web.loadUrl("file:///android_asset/index.html");
    }

    public final class PackWriter {
        @JavascriptInterface public void saveMod(String filename, String encoded) {
            if (filename == null || !filename.matches("[a-z0-9][a-z0-9-]{0,47}\\.nnmod")
                    || encoded == null || encoded.length() > 1_500_000) {
                runOnUiThread(() -> reportExport(false));
                return;
            }
            final byte[] bytes;
            try {
                bytes = Base64.decode(encoded, Base64.NO_WRAP);
            } catch (IllegalArgumentException error) {
                runOnUiThread(() -> reportExport(false));
                return;
            }
            runOnUiThread(() -> {
                if (pendingPack != null || isFinishing()) return;
                pendingPack = bytes;
                Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                save.addCategory(Intent.CATEGORY_OPENABLE);
                save.setType("application/octet-stream");
                save.putExtra(Intent.EXTRA_TITLE, filename);
                try {
                    startActivityForResult(save, SAVE_MOD);
                } catch (ActivityNotFoundException error) {
                    pendingPack = null;
                    reportExport(false);
                }
            });
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        Uri uri = resultCode == RESULT_OK && result != null ? result.getData() : null;
        if (uri != null && !"content".equals(uri.getScheme())) uri = null;
        if (requestCode == PICK_ROM && romCallback != null) {
            ValueCallback<Uri[]> callback = romCallback;
            romCallback = null;
            callback.onReceiveValue(uri == null ? null : new Uri[]{uri});
        } else if (requestCode == SAVE_MOD) {
            byte[] content = pendingPack;
            pendingPack = null;
            if (uri != null && content != null) writePack(uri, content);
        }
    }

    private void writePack(Uri destination, byte[] bytes) {
        new Thread(() -> {
            try (OutputStream stream = getContentResolver().openOutputStream(destination, "wt")) {
                if (stream == null) throw new IOException("Unable to open destination");
                stream.write(bytes);
            } catch (IOException | SecurityException error) {
                runOnUiThread(() -> reportExport(false));
                return;
            }
            runOnUiThread(() -> reportExport(true));
        }, "write-mod-pack").start();
    }

    private void reportExport(boolean success) {
        if (web != null && !isFinishing()) {
            web.evaluateJavascript("window.reportAndroidExport(" + success + ")", null);
        }
    }

    @Override protected void onDestroy() {
        if (romCallback != null) romCallback.onReceiveValue(null);
        romCallback = null;
        if (web != null) {
            web.removeJavascriptInterface("AndroidEditor");
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
