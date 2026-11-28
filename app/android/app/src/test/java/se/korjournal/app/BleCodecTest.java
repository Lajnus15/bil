package se.korjournal.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.fail;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Base64;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.Test;

/** Kontrollerar att BleCodec är kompatibel med Python-sidan (pi/tests/ble_vectors.json). */
public class BleCodecTest {

    private static String vectors() throws Exception {
        File f = new File("../../../pi/tests/ble_vectors.json");
        return new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
    }

    private static String field(String json, String name) {
        Matcher m = Pattern.compile("\"" + name + "\":\\s*\"([^\"]*)\"").matcher(json);
        if (!m.find()) throw new AssertionError("saknar " + name);
        return m.group(1);
    }

    private static String[] frames(String json) {
        Matcher m = Pattern.compile("\"frames_b64\":\\s*\\[([^\\]]*)\\]").matcher(json);
        if (!m.find()) throw new AssertionError("saknar frames");
        String[] parts = m.group(1).split(",");
        for (int i = 0; i < parts.length; i++) parts[i] = parts[i].trim().replace("\"", "");
        return parts;
    }

    @Test
    public void opensPythonEnvelope() throws Exception {
        String v = vectors();
        byte[] key = Base64.getDecoder().decode(field(v, "key_b64"));
        byte[] env = Base64.getDecoder().decode(field(v, "envelope_b64"));
        assertEquals("vektor", BleCodec.peekClientId(env));
        String json = BleCodec.open(key, env);
        assertEquals("{\"id\":1,\"method\":\"GET\",\"path\":\"/api/health\",\"headers\":{\"Authorization\":\"Bearer t\"}}", json);
    }

    @Test
    public void framesMatchPython() throws Exception {
        String v = vectors();
        byte[] env = Base64.getDecoder().decode(field(v, "envelope_b64"));
        String[] py = frames(v);
        List<byte[]> mine = BleCodec.split(42, env, 23);
        assertEquals(py.length, mine.size());
        BleCodec.Reassembler r = new BleCodec.Reassembler();
        Object[] done = null;
        for (int i = 0; i < py.length; i++) {
            assertArrayEquals(Base64.getDecoder().decode(py[i]), mine.get(i));
            Object[] res = r.feed(mine.get(i));
            if (res != null) done = res;
        }
        assertNotNull(done);
        assertEquals(42, (int) (Integer) done[0]);
        assertArrayEquals(env, (byte[]) done[1]);
    }

    @Test
    public void roundtripAndWrongKey() throws Exception {
        byte[] key = new byte[32];
        for (int i = 0; i < 32; i++) key[i] = (byte) i;
        String msg = "{\"id\":5,\"body\":\"åäö\"}";
        byte[] env = BleCodec.seal(key, "klient", msg);
        assertEquals(msg, BleCodec.open(key, env));
        try {
            BleCodec.open(new byte[32], env);
            fail("fel nyckel godtogs");
        } catch (BleCodec.CodecException expected) { }
    }
}
