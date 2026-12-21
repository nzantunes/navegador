package app.papaleguas.browser;

import android.content.Context;
import android.util.AttributeSet;
import android.view.View;
import android.webkit.WebView;

/**
 * WebView customizado que impede o Chromium/AwContents de congelar áudio e timers
 * quando o app Papaléguas vai para segundo plano ou a tela do celular apaga.
 */
public class KeepAliveWebView extends WebView {

    private volatile boolean keepAliveInBackground = false;

    public KeepAliveWebView(Context context) {
        super(context);
    }

    public KeepAliveWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public KeepAliveWebView(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
    }

    public void setKeepAliveInBackground(boolean keepAlive) {
        this.keepAliveInBackground = keepAlive;
    }

    public boolean isKeepAliveInBackground() {
        return keepAliveInBackground;
    }

    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        if (visibility != View.VISIBLE && keepAliveInBackground) {
            super.onWindowVisibilityChanged(View.VISIBLE);
            return;
        }
        super.onWindowVisibilityChanged(visibility);
    }

    @Override
    protected void onVisibilityChanged(View changedView, int visibility) {
        if (changedView == this && visibility != View.VISIBLE && keepAliveInBackground) {
            super.onVisibilityChanged(changedView, View.VISIBLE);
            return;
        }
        super.onVisibilityChanged(changedView, visibility);
    }
}
