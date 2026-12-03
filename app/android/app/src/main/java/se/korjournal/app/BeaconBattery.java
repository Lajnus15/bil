package se.korjournal.app;

/**
 * Beaconens batterinivå ur dess sändningar (ren Java, enhetstestad).
 *
 * <ul>
 *   <li>Minews egna ramar (tjänstedata 0xFFE1): {@code A1 <ramtyp> <batteri %> ...}, t.ex. info-ramen
 *       {@code A1 08}. Slås på i Minews app BeaconSET+.</li>
 *   <li>Eddystone-TLM (tjänstedata 0xFEAA): {@code 20 00 <spänning mV, 2 byte> ...}. Procent uppskattas
 *       för ett litiumbatteri (3,0 V fullt, 2,4 V tomt).</li>
 * </ul>
 */
final class BeaconBattery {
    static final int FULL_MV = 3000, EMPTY_MV = 2400;

    private BeaconBattery() { }

    /** Batteri i procent från Minews ram, eller -1. */
    static int minewPercent(byte[] d) {
        if (d == null || d.length < 3 || (d[0] & 0xff) != 0xA1) return -1;
        int p = d[2] & 0xff;
        return p <= 100 ? p : -1;
    }

    /** Batterispänning i mV från Eddystone-TLM, eller -1. */
    static int tlmMillivolts(byte[] d) {
        if (d == null || d.length < 4 || (d[0] & 0xff) != 0x20) return -1;
        int mv = ((d[2] & 0xff) << 8) | (d[3] & 0xff);
        return mv >= 1500 && mv <= 4000 ? mv : -1;   // 0 = beaconen mäter inte spänningen
    }

    static int percentFromMillivolts(int mv) {
        int p = (int) Math.round((mv - EMPTY_MV) * 100.0 / (FULL_MV - EMPTY_MV));
        return Math.max(0, Math.min(100, p));
    }
}
