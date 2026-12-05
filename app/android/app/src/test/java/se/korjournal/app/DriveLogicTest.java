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

    private double drive(int seconds) {
        l.beacon(true, t);
        fix(0, 0);
        fix(14, 50);
        double pos = 14;
        for (int i = 0; i < seconds; i++) { pos += 14; fix(pos, 50); }
        return pos;
    }

    @Test
    public void walkingIntoHouseWithBeaconStillReportedEndsDrive() {
        // Android säger aldrig att beaconen försvunnit, och gångfart nollställer stillaståendet.
        double pos = drive(100);
        long lastFast = t;
        long end = -1;
        for (int i = 0; i < 400 && end < 0; i++) {
            pos += 1.3;                         // gångfart, ~5 km/h
            DriveLogic.Out o = i < 60 ? fix(pos, 5) : l.tick(t += 1000);   // inomhus: inga punkter alls
            if (o.driveEndTs > 0) { end = o.driveEndTs; assertEquals("s1", o.driveEndKey); }
        }
        assertEquals(DriveLogic.Mode.LISTEN, l.mode);
        assertTrue("slutet efter 5 min utan bilfart", end - lastFast >= DriveLogic.STOP_TIMEOUT_MS);
        assertTrue(end - lastFast < DriveLogic.STOP_TIMEOUT_MS + 5000);
    }

    @Test
    public void driveEndWaitsAsLongAsServerMergesStops() {
        // Telefonen lämnar bilen efter 1 min: körningen slutar efter 2 min, men servern får veta det först vid 5 min.
        double pos = drive(100);
        long lastFast = t;
        for (int i = 0; i < 60; i++) fix(pos, 0);
        l.beacon(false, t);
        long end = -1;
        for (int i = 0; i < 400 && end < 0; i++) {
            DriveLogic.Out o = l.tick(t += 1000);
            if (o.driveEndTs > 0) end = o.driveEndTs;
            if (i == 125) assertEquals(DriveLogic.Mode.LISTEN, l.mode);
        }
        assertTrue(end - lastFast >= DriveLogic.STOP_TIMEOUT_MS);
        // Tillbaka och kör igen inom stoppet hade gett en ny körning utan slutsignal.
    }

    @Test
    public void scanMissesEndSessionWhenAndroidDoesNotNotice() {
        l.beacon(true, t);
        fix(0, 0);
        assertFalse(l.scan(false, t += 60_000).sessionEnded);
        assertTrue(l.beaconPresent);
        assertTrue(l.wantsScan(t));
        l.scan(false, t += 60_000);
        assertFalse(l.beaconPresent);
        assertTrue(l.goneByScan);
        boolean ended = false;
        for (int i = 0; i < 40 && !ended; i++) ended = l.tick(t += 15_000).sessionEnded;
        assertTrue(ended);
        assertEquals(DriveLogic.Mode.OFF, l.mode);
        assertFalse(l.wantsScan(t));
    }

    @Test
    public void scanHitResetsMisses() {
        l.beacon(true, t);
        l.scan(false, t += 60_000);
        l.scan(true, t += 60_000);
        l.scan(false, t += 60_000);
        assertTrue(l.beaconPresent);
    }

    @Test
    public void noScanWhileDrivingFast() {
        drive(30);
        assertFalse(l.wantsScan(t));
        for (int i = 0; i < 70; i++) fix(0, 0);
        assertTrue(l.wantsScan(t));
    }

    @Test
    public void leavingCarAfterDriveIsReportedFromFirstMissedScan() {
        double pos = drive(60);
        for (int i = 0; i < 25; i++) fix(pos, 0);           // parkerad
        assertTrue(l.wantsScan(t));
        assertNull(l.scan(true, t).leftCarKey);            // föraren sitter kvar
        for (int i = 0; i < 30; i++) { pos += 1.4; assertTrue(fix(pos, 5).keep); }   // går iväg
        long firstMiss = t;
        DriveLogic.Out o = l.scan(false, t);
        assertNull(o.leftCarKey);
        for (int i = 0; i < 30; i++) { pos += 1.4; fix(pos, 5); }
        o = l.scan(false, t);
        assertEquals("s1", o.leftCarKey);
        assertEquals(firstMiss, o.leftCarTs);
        assertFalse(fix(pos + 2, 5).keep);                  // promenaden efter det skickas inte alls
        // Tillbaka vid bilen: beskedet tas tillbaka.
        o = l.beacon(true, t += 60_000);
        assertEquals("s1", o.leftCarKey);
        assertEquals(-1, o.leftCarTs);
    }

    @Test
    public void scanSoonAfterStopDuringDrive() {
        double pos = drive(60);
        for (int i = 0; i < 10; i++) fix(pos, 0);
        assertFalse(l.wantsScan(t));
        for (int i = 0; i < 15; i++) fix(pos, 0);
        assertTrue(l.wantsScan(t));
    }

    @Test
    public void beaconGoneWhileJustNearCarIsNotLeavingAfterDrive() {
        l.beacon(true, t);
        fix(0, 0);
        assertNull(l.beacon(false, t += 1000).leftCarKey);
    }
}
