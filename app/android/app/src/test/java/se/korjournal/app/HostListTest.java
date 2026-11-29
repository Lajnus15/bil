package se.korjournal.app;

import static org.junit.Assert.assertEquals;

import java.util.Arrays;
import java.util.Collections;

import org.junit.Test;

public class HostListTest {
    @Test
    public void primaryFirstThenExtrasWithoutDuplicates() {
        assertEquals(Arrays.asList("10.0.0.5", "192.168.44.23"),
                HostList.order("10.0.0.5", Arrays.asList("192.168.44.23", "10.0.0.5", ""), null));
    }

    @Test
    public void lastGoodHostIsTriedFirst() {
        assertEquals(Arrays.asList("192.168.44.23", "10.0.0.5"),
                HostList.order("10.0.0.5", Collections.singletonList("192.168.44.23"), "192.168.44.23"));
    }

    @Test
    public void unknownLastGoodIsIgnored() {
        assertEquals(Collections.singletonList("10.0.0.5"), HostList.order("10.0.0.5", null, "1.2.3.4"));
    }

    @Test
    public void emptyPrimaryUsesExtras() {
        assertEquals(Collections.singletonList("192.168.44.23"),
                HostList.order(null, Collections.singletonList("192.168.44.23"), null));
    }

    @Test
    public void splitCsv() {
        assertEquals(Arrays.asList("a", "b"), HostList.split(" a, ,b "));
        assertEquals(Collections.emptyList(), HostList.split(null));
    }
}
