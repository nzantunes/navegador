package app.papaleguas.browser;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Reagenda o Job periódico do Papaléguas Edge AI após reinicialização do aparelho ou atualização do APK.
 */
public final class EdgeAiBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String act = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(act)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(act)
                || "android.intent.action.QUICKBOOT_POWERON".equals(act)) {
            EdgeAiJobService.schedulePeriodic(context);
        }
    }
}
