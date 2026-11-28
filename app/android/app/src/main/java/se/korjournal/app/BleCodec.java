package se.korjournal.app;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.zip.DataFormatException;
import java.util.zip.Deflater;
import java.util.zip.Inflater;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Protokoll för "HTTP över Bluetooth LE" – samma format som pi/korjournal/ble/codec.py.
 *
 * Kuvert: ver(1)=1 | idLen(1) | clientId | nonce(12) | AES-256-GCM(zlib(JSON)) + tag(16),
 * där huvudet (ver, idLen, clientId) är AAD. Ram: msgId(u16 BE) | seq(u16 BE) | flags(u8, bit0=sista) | data.
 *
 * Ren Java utan Android-beroenden så att den kan enhetstestas i JVM (BleCodecTest).
 */
public final class BleCodec {
    public static final String SERVICE_UUID = "6f1d0001-5c2a-4b7e-9e3a-6b6f726a6f75";
    public static final String REQ_UUID = "6f1d0002-5c2a-4b7e-9e3a-6b6f726a6f75";
    public static final String RESP_UUID = "6f1d0003-5c2a-4b7e-9e3a-6b6f726a6f75";
    public static final String INFO_UUID = "6f1d0004-5c2a-4b7e-9e3a-6b6f726a6f75";
    public static final int VERSION = 1;
    public static final int NONCE_LEN = 12;
    public static final int FRAME_HEADER = 5;
    private static final SecureRandom RANDOM = new SecureRandom();

    private BleCodec() { }

    public static final class CodecException extends Exception {
        public CodecException(String msg) { super(msg); }
        public CodecException(String msg, Throwable cause) { super(msg, cause); }
    }

    private static byte[] header(String clientId) throws CodecException {
        byte[] cid = clientId.getBytes(StandardCharsets.UTF_8);
        if (cid.length == 0 || cid.length > 255) throw new CodecException("ogiltigt klient-id");
        byte[] h = new byte[2 + cid.length];
        h[0] = (byte) VERSION;
        h[1] = (byte) cid.length;
        System.arraycopy(cid, 0, h, 2, cid.length);
        return h;
    }

    public static byte[] seal(byte[] key, String clientId, String json) throws CodecException {
        byte[] nonce = new byte[NONCE_LEN];
        RANDOM.nextBytes(nonce);
        return seal(key, clientId, json, nonce);
    }

    public static byte[] seal(byte[] key, String clientId, String json, byte[] nonce) throws CodecException {
        try {
            byte[] head = header(clientId);
            byte[] plain = deflate(json.getBytes(StandardCharsets.UTF_8));
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, nonce));
            c.updateAAD(head);
            byte[] ct = c.doFinal(plain);
            return ByteBuffer.allocate(head.length + NONCE_LEN + ct.length).put(head).put(nonce).put(ct).array();
        } catch (CodecException e) {
            throw e;
        } catch (Exception e) {
            throw new CodecException("kunde inte kryptera", e);
        }
    }

    public static String peekClientId(byte[] env) throws CodecException {
        if (env.length < 2 || (env[0] & 0xFF) != VERSION) throw new CodecException("okänd protokollversion");
        int n = env[1] & 0xFF;
        if (env.length < 2 + n + NONCE_LEN + 16) throw new CodecException("för kort kuvert");
        return new String(env, 2, n, StandardCharsets.UTF_8);
    }

    public static String open(byte[] key, byte[] env) throws CodecException {
        String clientId = peekClientId(env);
        byte[] head = header(clientId);
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"),
                    new GCMParameterSpec(128, env, head.length, NONCE_LEN));
            c.updateAAD(head);
            int off = head.length + NONCE_LEN;
            byte[] plain = c.doFinal(env, off, env.length - off);
            return new String(inflate(plain), StandardCharsets.UTF_8);
        } catch (Exception e) {
            throw new CodecException("kunde inte dekryptera meddelandet", e);
        }
    }

    public static List<byte[]> split(int msgId, byte[] data, int maxFrame) throws CodecException {
        int chunk = maxFrame - FRAME_HEADER;
        if (chunk < 1) throw new CodecException("för liten ramstorlek");
        int count = Math.max(1, (data.length + chunk - 1) / chunk);
        if (count > 0xFFFF) throw new CodecException("meddelandet är för stort");
        List<byte[]> out = new ArrayList<>(count);
        for (int i = 0; i < count; i++) {
            int start = i * chunk;
            int len = Math.min(chunk, data.length - start);
            if (len < 0) len = 0;
            ByteBuffer b = ByteBuffer.allocate(FRAME_HEADER + len);
            b.putShort((short) (msgId & 0xFFFF)).putShort((short) i).put((byte) (i == count - 1 ? 1 : 0));
            b.put(data, start, len);
            out.add(b.array());
        }
        return out;
    }

    /** Sätter ihop ramar till kompletta kuvert. */
    public static final class Reassembler {
        private static final class Partial {
            final Map<Integer, byte[]> parts = new HashMap<>();
            int last = -1;
            int bytes = 0;
            final long started = System.currentTimeMillis();
        }

        private final Map<Integer, Partial> partial = new HashMap<>();
        private final long timeoutMs;
        private final int maxBytes;

        public Reassembler() { this(30000, 8 * 1024 * 1024); }

        public Reassembler(long timeoutMs, int maxBytes) {
            this.timeoutMs = timeoutMs;
            this.maxBytes = maxBytes;
        }

        /** Returnerar {msgId, kuvert} när ett meddelande är komplett, annars null. */
        public synchronized Object[] feed(byte[] frame) throws CodecException {
            if (frame.length < FRAME_HEADER) throw new CodecException("för kort ram");
            ByteBuffer b = ByteBuffer.wrap(frame);
            int msgId = b.getShort() & 0xFFFF;
            int seq = b.getShort() & 0xFFFF;
            int flags = b.get() & 0xFF;
            long now = System.currentTimeMillis();
            Iterator<Map.Entry<Integer, Partial>> it = partial.entrySet().iterator();
            while (it.hasNext()) if (now - it.next().getValue().started > timeoutMs) it.remove();
            Partial p = partial.get(msgId);
            if (p == null) { p = new Partial(); partial.put(msgId, p); }
            byte[] data = new byte[frame.length - FRAME_HEADER];
            System.arraycopy(frame, FRAME_HEADER, data, 0, data.length);
            p.parts.put(seq, data);
            p.bytes += data.length;
            if (p.bytes > maxBytes) { partial.remove(msgId); throw new CodecException("meddelandet är för stort"); }
            if ((flags & 1) != 0) p.last = seq;
            if (p.last >= 0 && p.parts.size() == p.last + 1) {
                partial.remove(msgId);
                ByteArrayOutputStream out = new ByteArrayOutputStream(p.bytes);
                for (int i = 0; i <= p.last; i++) out.write(p.parts.get(i), 0, p.parts.get(i).length);
                return new Object[] { msgId, out.toByteArray() };
            }
            return null;
        }
    }

    static byte[] deflate(byte[] in) {
        Deflater d = new Deflater(6);   // zlib-format, som Pythons zlib.compress
        d.setInput(in);
        d.finish();
        ByteArrayOutputStream out = new ByteArrayOutputStream(Math.max(64, in.length / 2));
        byte[] buf = new byte[8192];
        while (!d.finished()) out.write(buf, 0, d.deflate(buf));
        d.end();
        return out.toByteArray();
    }

    static byte[] inflate(byte[] in) throws DataFormatException {
        Inflater inf = new Inflater();
        inf.setInput(in);
        ByteArrayOutputStream out = new ByteArrayOutputStream(in.length * 4);
        byte[] buf = new byte[16384];
        while (!inf.finished()) {
            int n = inf.inflate(buf);
            if (n == 0 && (inf.needsInput() || inf.needsDictionary())) break;
            out.write(buf, 0, n);
        }
        inf.end();
        return out.toByteArray();
    }
}
