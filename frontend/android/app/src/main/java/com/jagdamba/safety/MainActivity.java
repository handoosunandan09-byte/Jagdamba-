package com.jagdamba.safety;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Our own plugin (protection when the app is closed) must be registered before the bridge starts
        registerPlugin(GuardPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
