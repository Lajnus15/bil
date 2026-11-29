package se.korjournal.app;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;

/**
 * Vilka adresser bilenheten provas på, i ordning: den som svarade senast, den parkopplade
 * adressen (surfzonen) och sedan övriga kända adresser (t.ex. Bluetooth-internetdelningens nät).
 */
public final class HostList {
    private HostList() { }

    public static List<String> order(String primary, List<String> extra, String lastGood) {
        LinkedHashSet<String> all = new LinkedHashSet<>();
        if (primary != null && !primary.isEmpty()) all.add(primary);
        if (extra != null) for (String h : extra) if (h != null && !h.isEmpty()) all.add(h);
        List<String> out = new ArrayList<>();
        if (lastGood != null && all.contains(lastGood)) out.add(lastGood);
        for (String h : all) if (!h.equals(lastGood)) out.add(h);
        return out;
    }

    /** "a,b,c" → [a, b, c] (för lagring i SharedPreferences). */
    public static List<String> split(String csv) {
        List<String> out = new ArrayList<>();
        if (csv == null) return out;
        for (String s : csv.split(",")) if (!s.trim().isEmpty()) out.add(s.trim());
        return out;
    }
}
