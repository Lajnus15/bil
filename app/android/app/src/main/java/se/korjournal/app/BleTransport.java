package se.korjournal.app;

import android.content.Context;
import android.util.Base64;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.atomic.AtomicInteger;

/** Ett API-anrop till bilenheten via Bluetooth ("HTTP över BLE"). */
public final class BleTransport {
    private static final AtomicInteger IDS = new AtomicInteger(1);

    private BleTransport() { }

    public static final class Result {
        public int status;
        public String contentType;
        public String contentDisposition;
        public String text;      // för text/JSON
        public String base64;    // för binära svar
    }

    public static Result request(Context ctx, String method, String path, JSONObject headers, String body,
                                 boolean binary, long timeoutMs) throws Exception {
        String clientId = BleStore.clientId(ctx);
        byte[] key = BleStore.key(ctx);
        if (clientId == null || key == null) throw new IllegalStateException("Bluetooth är inte parkopplat");

        JSONObject req = new JSONObject();
        req.put("id", IDS.getAndIncrement());
        req.put("method", method);
        req.put("path", path);
        JSONObject h = new JSONObject();
        if (headers != null) {
            Iterator<String> it = headers.keys();
            while (it.hasNext()) { String k = it.next(); h.put(k, headers.optString(k)); }
        }
        if (!h.has("Authorization")) {
            String token = BleStore.token(ctx);
            if (token != null) h.put("Authorization", "Bearer " + token);
        }
        req.put("headers", h);
        if (body != null) req.put("body", body);

        byte[] reply = BleClient.get(ctx).exchange(BleCodec.seal(key, clientId, req.toString()), timeoutMs);
        JSONObject r = new JSONObject(BleCodec.open(key, reply));
        Result out = new Result();
        out.status = r.optInt("status", 500);
        out.contentType = r.optString("contentType", null);
        out.contentDisposition = r.isNull("contentDisposition") ? null : r.optString("contentDisposition", null);
        if (r.has("body_b64")) {
            if (binary) out.base64 = r.getString("body_b64");
            else out.text = new String(Base64.decode(r.getString("body_b64"), Base64.DEFAULT), StandardCharsets.UTF_8);
        } else {
            String text = r.optString("body", "");
            if (binary && out.status < 400) out.base64 = Base64.encodeToString(text.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
            else out.text = text;
        }
        return out;
    }
}
