package se.korjournal.app;

import static org.junit.Assert.*;

import org.junit.Test;

public class DriveLogicTest {
    private int n;
    private final DriveLogic l = new DriveLogic(() -> "s" + (++n));
    private static final double LAT = 59.33, LON = 18.06;
    private static final double M = 1 / 111320.0;

    private long t = 1_000_000;

    private DriveLogic.Out fix(double northM, double kmh) {
        t += 1000;
        return l.location(t, LAT + northM * M, LON, kmh / 3.6, 5);
    }

    @Test
    public void beaconAloneDoesNotLog() {
        assertTrue(l.beacon(true, t).sessionStarted);
        assertEquals(DriveLogic.Mode.LISTEN, l.mode);
        for (int i = 0; i < 120; i++) assertFalse(fix(0, 0).keep);
        // Stilla länge nära bilen → vila (ingen GPS).
        t += DriveLogic.REST_AFTER_MS;
        l.tick(t);
        assertEquals(DriveLogic.Mode.REST, l.mode);
        assertFalse(fix(0, 0).keep);
    }

    @Test
    public void drivingStartsWithAnchorAndStopsAfterTimeout() {
        l.beacon(true, t);
        for (int i = 0; i < 30; i++) fix(0, 0);
        long lastStill = t;
        DriveLogic.Out o = fix(14, 50);
        assertEquals(DriveLogic.Mode.DRIVE, l.mode);
        assertTrue(o.keep);
        assertNotNull(o.anchorPoint);
        assertEquals(lastStill, o.anchorTs);
        double pos = 14;
        for (int i = 0; i < 300; i++) { pos += 14; assertTrue(fix(pos, 50).keep); }
        assertTrue(l.driveDistanceM > 4000);
        // Stopp vid rött ljus: fortsätter.
        for (int i = 0; i < 60; i++) assertTrue(fix(pos, 0).keep);
        assertEquals(DriveLogic.Mode.DRIVE, l.mode);
        for (int i = 0; i < 300; i++) fix(pos, 0);
        assertEquals(DriveLogic.Mode.LISTEN, l.mode);
    }

    @Test
    public void walkingAwayFromCarIsNotSentAndSessionEnds() {
        l.beacon(true, t);
        fix(0, 0);
        fix(14, 50);
        double pos = 14;
        for (int i = 0; i < 100; i++) { pos += 14; fix(pos, 50); }
        for (int i = 0; i < 20; i++) fix(pos, 0);
        l.beacon(false, t);
        for (int i = 0; i < 60; i++) { pos += 1.4; assertFalse(fix(pos, 5).keep); }
        t += DriveLogic.DRIVE_BEACON_GONE_MS;
        l.tick(t);
        assertEquals(DriveLogic.Mode.LISTEN, l.mode);
        t += DriveLogic.BEACON_GONE_MS;
        DriveLogic.Out o = l.tick(t);
        assertTrue(o.sessionEnded);
        assertEquals(DriveLogic.Mode.OFF, l.mode);
        assertTrue(l.beacon(true, t).sessionStarted);
        assertEquals("s2", l.sessionKey);
    }

    @Test
    public void shortErrandKeepsSession() {
        l.beacon(true, t);
        fix(0, 0);
        fix(14, 50);
        l.beacon(false, t);
        t += 3 * 60_000;
        l.tick(t);
        DriveLogic.Out o = l.beacon(true, t);
        assertFalse(o.sessionStarted);
        assertEquals("s1", l.sessionKey);
    }

    @Test
    public void wakeFromRestAnchorsAtWakeTime() {
        l.beacon(true, t);
        fix(0, 0);
        t += DriveLogic.REST_AFTER_MS;
        l.tick(t);
        assertEquals(DriveLogic.Mode.REST, l.mode);
        t += 3_600_000;
        l.motion(t);
        long wake = t;
        assertEquals(DriveLogic.Mode.LISTEN, l.mode);
        DriveLogic.Out o = fix(14, 30);
        assertEquals(DriveLogic.Mode.DRIVE, l.mode);
        assertEquals(wake, o.anchorTs);
    }

    @Test
    public void inaccurateFixDoesNotStartDriving() {
        l.beacon(true, t);
        t += 1000;
        assertFalse(l.location(t, LAT, LON, 20, 300).keep);
        assertEquals(DriveLogic.Mode.LISTEN, l.mode);
    }
}
