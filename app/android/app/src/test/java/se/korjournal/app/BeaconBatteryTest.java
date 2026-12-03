package se.korjournal.app;

import static org.junit.Assert.*;

import org.junit.Test;

public class BeaconBatteryTest {
    private static byte[] b(int... v) {
        byte[] out = new byte[v.length];
        for (int i = 0; i < v.length; i++) out[i] = (byte) v[i];
        return out;
    }

    @Test
    public void minewInfoFrame() {
        assertEquals(87, BeaconBattery.minewPercent(b(0xA1, 0x08, 87, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66)));
        assertEquals(100, BeaconBattery.minewPercent(b(0xA1, 0x01, 100, 0, 0)));
    }

    @Test
    public void minewRejectsOtherFrames() {
        assertEquals(-1, BeaconBattery.minewPercent(b(0xA2, 0x08, 87)));
        assertEquals(-1, BeaconBattery.minewPercent(b(0xA1, 0x08, 200)));
        assertEquals(-1, BeaconBattery.minewPercent(b(0xA1)));
        assertEquals(-1, BeaconBattery.minewPercent(null));
    }

    @Test
    public void eddystoneTlm() {
        // TLM: version 0, 2950 mV (0x0B86), temperatur, räknare ...
        assertEquals(2950, BeaconBattery.tlmMillivolts(b(0x20, 0x00, 0x0B, 0x86, 0x14, 0x00)));
        assertEquals(-1, BeaconBattery.tlmMillivolts(b(0x20, 0x00, 0x00, 0x00)));    // mäts inte
        assertEquals(-1, BeaconBattery.tlmMillivolts(b(0x10, 0x00, 0x0B, 0x86)));    // URL-ram
    }

    @Test
    public void percentFromVoltage() {
        assertEquals(100, BeaconBattery.percentFromMillivolts(3100));
        assertEquals(50, BeaconBattery.percentFromMillivolts(2700));
        assertEquals(0, BeaconBattery.percentFromMillivolts(2200));
    }
}
