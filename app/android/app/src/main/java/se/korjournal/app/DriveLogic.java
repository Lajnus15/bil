package se.korjournal.app;

/**
 * När telefonen ska logga, och hur ofta. Ren logik utan Android, så att den kan testas.
 *
 * Beaconen i bilen sänder hela tiden (den är batteridriven). Att den syns betyder bara att telefonen
 * är nära bilen; farten avgör om bilen kör. Själva resorna (start, stopp, slut, sammanslagning vid
 * korta stopp) beräknas på servern. Här avgörs bara GPS-läget och vilka punkter
 * som skickas:
 *
 * <ul>
 *   <li>{@link Mode#OFF}: beaconen syns inte. Ingen GPS och ingen tjänst.</li>
 *   <li>{@link Mode#LISTEN}: nära bilen. GPS var 5:e sekund för att se om bilen börjar rulla.
 *       Punkterna skickas inte, eftersom telefonen kan bäras omkring. Bara positionen strax före
 *       start skickas, som startpunkt.</li>
 *   <li>{@link Mode#DRIVE}: körning. GPS så ofta telefonen kan (1–10 Hz), och allt skickas så länge
 *       beaconen syns. Det gäller även när bilen står still, så att servern ser stoppet.</li>
 *   <li>{@link Mode#REST}: nära bilen men stilla länge, t.ex. när bilen står på uppfarten. Ingen GPS
 *       förrän telefonen rör sig (rörelsesensorn) eller beaconen dyker upp igen.</li>
 * </ul>
 *
 * En session är en period då beaconen syns. Den avslutas när
 * beaconen varit borta en stund och telefonen inte kör.
 */
public final class DriveLogic {
    public enum Mode { OFF, LISTEN, DRIVE, REST }

    public static final double DRIVE_SPEED_MS = 7 / 3.6;       // samma gräns som serverns resedetektering
    public static final double STOP_SPEED_MS = 3 / 3.6;
    public static final long STOP_TIMEOUT_MS = 5 * 60_000L;     // stilla så länge under körning → LISTEN
    public static final long REST_AFTER_MS = 10 * 60_000L;      // stilla så länge nära bilen → REST
    public static final long BEACON_GONE_MS = 5 * 60_000L;      // beaconen borta så länge → sessionen slut
    public static final long DRIVE_BEACON_GONE_MS = 2 * 60_000L; // under körning utan beacon och utan fart
    public static final double MAX_ACCURACY_M = 50;
    /** Så många missade skanningar i rad innan beaconen räknas som borta (om Android inte märkt det). */
    public static final int SCAN_MISSES = 2;
    /** Under körning skannas efter beaconen när bilen inte haft fart på så här länge (då kan föraren ha gått). */
    public static final long DRIVE_SCAN_AFTER_MS = 20_000L;

    public Mode mode = Mode.OFF;
    public String sessionKey;
    public long sessionStart;
    public boolean beaconPresent;
    public long beaconGoneSince = -1;
    public long stillSince = -1;
    public long wakeTs = -1;
    public long lastFastTs = -1;
    /** Senaste noggranna position (och var telefonen senast stod still). */
    public double lastLat = Double.NaN, lastLon = Double.NaN, lastAcc = Double.NaN;
    public double stillLat = Double.NaN, stillLon = Double.NaN, stillAcc = Double.NaN;
    public long stillTs = -1;
    /** Sträcka och starttid för pågående körning (för notisen och appen). */
    public double driveDistanceM;
    public long driveStart = -1;
    /** Missade skanningar i rad, och om beaconen senast förklarades borta av skanningen (inte av Android). */
    public int scanMisses;
    public boolean goneByScan;
    /** Körningen har slutat men servern har inte fått veta det än (först när bilen stått still lika länge som servern kräver). */
    public boolean driveEndPending;
    /** Första missade skanningen i en följd (-1 = ingen). */
    public long firstMissTs = -1;
    /** När telefonen lämnade bilen efter en körning: beaconen hördes inte längre (-1 = är kvar / okänt). */
    public long leftCarTs = -1;

    /** Resultat av en händelse: vad tjänsten ska göra. */
    public static final class Out {
        public boolean modeChanged;
        public boolean sessionStarted;
        public boolean sessionEnded;
        /** Skicka en stillastående startpunkt före punkten (där bilen stod innan den började rulla). */
        public double[] anchorPoint;   // {lat, lon, noggrannhet}
        public long anchorTs;
        /** Punkten ska sparas och skickas. */
        public boolean keep;
        /** Körningen tog slut (tidpunkt, och i vilken session) – servern avslutar resan direkt i stället för att vänta. */
        public long driveEndTs = -1;
        public String driveEndKey;
        /** Ändrat besked om att telefonen lämnat bilen (i sessionen leftCarKey): tid, eller -1 = rensa. */
        public String leftCarKey;
        public long leftCarTs = -1;
    }

    private final java.util.function.Supplier<String> keys;

    public DriveLogic(java.util.function.Supplier<String> keys) { this.keys = keys; }

    private void setMode(Out o, Mode m) {
        if (mode != m) { mode = m; o.modeChanged = true; }
    }

    public Out beacon(boolean present, long now) {
        Out o = new Out();
        beaconPresent = present;
        if (present) {
            beaconGoneSince = -1;
            scanMisses = 0;
            firstMissTs = -1;
            goneByScan = false;
            if (leftCarTs >= 0 && sessionKey != null) {
                // Tillbaka vid bilen (eller så var det ett glapp i Bluetooth): beskedet gäller inte längre.
                leftCarTs = -1;
                o.leftCarKey = sessionKey;
                o.leftCarTs = -1;
            }
            if (mode == Mode.OFF) {
                sessionKey = keys.get();
                sessionStart = now;
                o.sessionStarted = true;
                stillSince = now;
                wakeTs = now;
                setMode(o, Mode.LISTEN);
            } else if (mode == Mode.REST) {
                wake(o, now);
            }
        } else if (beaconGoneSince < 0) {
            beaconGoneSince = now;
            if ((mode == Mode.DRIVE || driveEndPending) && sessionKey != null) {
                // Föraren har gått från bilen. Servern kortar av resan vid sista stoppet före denna tid,
                // så tiden ska vara så tidig som möjligt men aldrig innan telefonen faktiskt lämnat bilen:
                // den första missade skanningen (beaconen hördes inte alls under den).
                leftCarTs = firstMissTs >= 0 ? firstMissTs : now;
                o.leftCarKey = sessionKey;
                o.leftCarTs = leftCarTs;
            }
        }
        return o;
    }

    /**
     * Resultat av en kort Bluetooth-skanning efter beaconen. Android märker ibland inte (eller sent) att
     * beaconen försvunnit; då avgör skanningen. Två missar i rad = borta sedan den första missen.
     */
    public Out scan(boolean seen, long now) {
        if (seen) {
            if (beaconPresent && mode != Mode.OFF) { scanMisses = 0; firstMissTs = -1; return new Out(); }
            return beacon(true, now);
        }
        Out o = new Out();
        if (!beaconPresent) return o;
        if (scanMisses == 0) firstMissTs = now;
        if (++scanMisses >= SCAN_MISSES) {
            o = beacon(false, now);
            goneByScan = true;
            tickInto(o, now);
        }
        return o;
    }

    /** Ska telefonen skanna efter beaconen nu? Inte under körning i fart (då är bilen uppenbart där). */
    public boolean wantsScan(long now) {
        if (mode == Mode.OFF) return false;
        if (mode == Mode.DRIVE && beaconPresent) return lastFastTs >= 0 && now - lastFastTs >= DRIVE_SCAN_AFTER_MS;
        return true;
    }

    /** Rörelsesensorn (significant motion) har löst ut. */
    public Out motion(long now) {
        Out o = new Out();
        if (mode == Mode.REST) wake(o, now);
        return o;
    }

    private void wake(Out o, long now) {
        stillSince = now;
        wakeTs = now;
        setMode(o, Mode.LISTEN);
    }

    public Out location(long ts, double lat, double lon, double speed, double acc) {
        Out o = new Out();
        if (mode == Mode.OFF || mode == Mode.REST) return o;
        boolean accurate = acc <= MAX_ACCURACY_M;
        boolean fast = accurate && speed >= DRIVE_SPEED_MS;
        if (fast) lastFastTs = ts;

        if (mode == Mode.LISTEN) {
            if (fast && beaconPresent) {
                // Bilen började rulla: startpunkt där den stod, med tiden då den senast stod still.
                double[] at = !Double.isNaN(stillLat) ? new double[] { stillLat, stillLon, stillAcc }
                        : !Double.isNaN(lastLat) ? new double[] { lastLat, lastLon, lastAcc } : null;
                long t = Math.max(Math.max(stillTs, wakeTs), sessionStart);
                if (at != null && t > 0 && t < ts) { o.anchorPoint = at; o.anchorTs = t; }
                driveDistanceM = 0;
                driveStart = ts;
                driveEndPending = false;
                stillSince = -1;
                leftCarTs = -1;
                setMode(o, Mode.DRIVE);
                o.keep = true;
                remember(lat, lon, acc);
                return o;
            }
            if (accurate && speed < STOP_SPEED_MS) {
                stillLat = lat; stillLon = lon; stillAcc = acc; stillTs = ts;
                if (stillSince < 0) stillSince = ts;
            } else if (accurate) {
                stillSince = -1;            // går omkring nära bilen
            }
            if (accurate) remember(lat, lon, acc);
            tickInto(o, ts);
            return o;
        }

        // DRIVE
        if (!beaconPresent && !fast) {
            // Telefonen har lämnat bilen (går i väg): punkterna hör inte till bilen.
            tickInto(o, ts);
            return o;
        }
        o.keep = true;
        if (accurate) {
            if (!Double.isNaN(lastLat)) driveDistanceM += haversine(lastLat, lastLon, lat, lon);
            remember(lat, lon, acc);
            if (speed < STOP_SPEED_MS) {
                if (stillSince < 0) stillSince = ts;
                stillLat = lat; stillLon = lon; stillAcc = acc; stillTs = ts;
            } else {
                stillSince = -1;
            }
        }
        tickInto(o, ts);
        return o;
    }

    private long lastCar() { return lastFastTs >= 0 ? lastFastTs : driveStart; }

    private void remember(double lat, double lon, double acc) {
        lastLat = lat; lastLon = lon; lastAcc = acc;
    }

    /** Anropas regelbundet (även utan GPS-fix). */
    public Out tick(long now) {
        Out o = new Out();
        tickInto(o, now);
        return o;
    }

    private void tickInto(Out o, long now) {
        if (mode == Mode.OFF) return;
        if (mode == Mode.DRIVE) {
            boolean stoppedLong = stillSince >= 0 && now - stillSince >= STOP_TIMEOUT_MS;
            boolean leftCar = !beaconPresent && beaconGoneSince >= 0 && now - beaconGoneSince >= DRIVE_BEACON_GONE_MS
                    && (lastFastTs < 0 || now - lastFastTs >= DRIVE_BEACON_GONE_MS);
            // Ingen bilfart på länge, t.ex. när telefonen burits in i huset (gångfart nollställer stillaståendet,
            // och inomhus kommer inga noggranna punkter). Gäller även utan en enda GPS-punkt.
            boolean noCarSpeed = lastCar() >= 0 && now - lastCar() >= STOP_TIMEOUT_MS;
            if (!stoppedLong && !leftCar && !noCarSpeed) return;
            driveEndPending = true;
            setMode(o, Mode.LISTEN);
            driveStart = -1;
            if (stillSince < 0) stillSince = now;
        }
        // Servern slår ihop stopp kortare än så till en resa – säg till först när stoppet är lika långt.
        boolean ending = !beaconPresent && beaconGoneSince >= 0 && now - beaconGoneSince >= BEACON_GONE_MS;
        if (driveEndPending && sessionKey != null && (ending || lastCar() < 0 || now - lastCar() >= STOP_TIMEOUT_MS)) {
            driveEndPending = false;
            o.driveEndTs = now;
            o.driveEndKey = sessionKey;
        }
        if (ending) {
            o.sessionEnded = true;
            setMode(o, Mode.OFF);
            sessionKey = null;
            stillSince = -1;
            return;
        }
        if (mode == Mode.LISTEN && stillSince >= 0 && now - stillSince >= REST_AFTER_MS) {
            setMode(o, Mode.REST);
        }
    }

    public static double haversine(double lat1, double lon1, double lat2, double lon2) {
        double r = 6371008.8;
        double p1 = Math.toRadians(lat1), p2 = Math.toRadians(lat2);
        double dp = p2 - p1, dl = Math.toRadians(lon2 - lon1);
        double a = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
        return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
    }
}
