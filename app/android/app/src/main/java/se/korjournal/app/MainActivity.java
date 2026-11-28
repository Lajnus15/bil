package se.korjournal.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Eget plugin för säker kommunikation med bilenheten (se PiPlugin).
        registerPlugin(PiPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
