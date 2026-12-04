package se.korjournal.app.car;

import android.util.Log;

import androidx.annotation.NonNull;
import androidx.car.app.CarContext;
import androidx.car.app.Screen;
import androidx.car.app.hardware.CarHardwareManager;
import androidx.car.app.hardware.common.CarValue;
import androidx.car.app.hardware.common.OnCarDataAvailableListener;
import androidx.car.app.hardware.info.CarInfo;
import androidx.car.app.hardware.info.EnergyLevel;
import androidx.car.app.hardware.info.EnergyProfile;
import androidx.car.app.hardware.info.Mileage;
import androidx.car.app.hardware.info.Model;
import androidx.car.app.hardware.info.Speed;
import androidx.car.app.model.Action;
import androidx.car.app.model.ActionStrip;
import androidx.car.app.model.ItemList;
import androidx.car.app.model.ListTemplate;
import androidx.car.app.model.ParkedOnlyOnClickListener;
import androidx.car.app.model.Row;
import androidx.car.app.model.Template;
import androidx.core.content.ContextCompat;
import androidx.lifecycle.DefaultLifecycleObserver;
import androidx.lifecycle.LifecycleOwner;

import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.Executor;

/** Testvy: visar vad bilen delar via Android Auto och sparar det så att det syns i appen på telefonen. */
final class CarInfoScreen extends Screen {
    private static final String TAG = "KorjournalCar";
    static final List<String> PERMISSIONS = Arrays.asList(
            "com.google.android.gms.permission.CAR_MILEAGE",
            "com.google.android.gms.permission.CAR_SPEED",
            "com.google.android.gms.permission.CAR_FUEL");
    private static final Locale SV = Locale.forLanguageTag("sv-SE");

    private String model = "Väntar…", mileage = "Väntar…", speed = "Väntar…", energy = "Väntar…", profile = "Väntar…";
    private long lastInvalidate;
    private CarInfo info;
    private final Executor exec;

    private final OnCarDataAvailableListener<Mileage> onMileage = (Mileage m) -> {
        mileage = value(m.getOdometerMeters(), v -> String.format(SV, "%.1f km", v / 1000f));
        CarDataStore.put(getCarContext(), "odometerKm", m.getOdometerMeters(), 1 / 1000f, mileage);
        refresh();
    };
    private final OnCarDataAvailableListener<Speed> onSpeed = (Speed s) -> {
        CarValue<Float> v = s.getDisplaySpeedMetersPerSecond();
        if (v.getStatus() != CarValue.STATUS_SUCCESS) v = s.getRawSpeedMetersPerSecond();
        speed = value(v, x -> String.format(SV, "%.0f km/h", x * 3.6f));
        CarDataStore.put(getCarContext(), "speedKmh", v, 3.6f, speed);
        refresh();
    };
    private final OnCarDataAvailableListener<EnergyLevel> onEnergy = (EnergyLevel e) -> {
        String fuel = value(e.getFuelPercent(), x -> String.format(SV, "%.0f %%", x));
        String range = value(e.getRangeRemainingMeters(), x -> String.format(SV, "%.0f km", x / 1000f));
        energy = "Bränsle " + fuel + " · räckvidd " + range;
        CarDataStore.put(getCarContext(), "fuelPercent", e.getFuelPercent(), 1f, fuel);
        CarDataStore.put(getCarContext(), "rangeKm", e.getRangeRemainingMeters(), 1 / 1000f, range);
        refresh();
    };

    CarInfoScreen(@NonNull CarContext c) {
        super(c);
        exec = ContextCompat.getMainExecutor(c);
        getLifecycle().addObserver(new DefaultLifecycleObserver() {
            @Override public void onCreate(@NonNull LifecycleOwner owner) { start(); }
            @Override public void onDestroy(@NonNull LifecycleOwner owner) { stop(); }
        });
    }

    private interface Fmt<T> { String f(T v); }

    /** Värdet, eller varför det saknas. */
    static <T> String value(CarValue<T> v, Fmt<T> fmt) {
        if (v == null) return "Saknas";
        switch (v.getStatus()) {
            case CarValue.STATUS_SUCCESS: return v.getValue() == null ? "Tomt" : fmt.f(v.getValue());
            case CarValue.STATUS_UNIMPLEMENTED: return "Bilen delar inte detta";
            case CarValue.STATUS_UNAVAILABLE: return "Inte tillgängligt just nu";
            default: return "Okänt";
        }
    }

    private void start() {
        try {
            info = getCarContext().getCarService(CarHardwareManager.class).getCarInfo();
        } catch (Exception e) {
            Log.w(TAG, "Bilens data går inte att nå: " + e);
            model = mileage = speed = energy = profile = "Inte tillgängligt: " + e.getClass().getSimpleName();
            CarDataStore.note(getCarContext(), "error", model);
            return;
        }
        try {
            info.fetchModel(exec, (Model m) -> {
                String name = value(m.getName(), v -> v), maker = value(m.getManufacturer(), v -> v),
                        year = value(m.getYear(), v -> Integer.toString(v));
                model = maker + " · " + name + " · " + year;
                CarDataStore.note(getCarContext(), "model", model);
                refresh();
            });
        } catch (Exception e) { model = denied(e); }
        try {
            info.fetchEnergyProfile(exec, (EnergyProfile p) -> {
                profile = value(p.getFuelTypes(), v -> v.isEmpty() ? "Inga" : v.toString());
                CarDataStore.note(getCarContext(), "fuelTypes", profile);
                refresh();
            });
        } catch (Exception e) { profile = denied(e); }
        try { info.addMileageListener(exec, onMileage); } catch (Exception e) { mileage = denied(e); }
        try { info.addSpeedListener(exec, onSpeed); } catch (Exception e) { speed = denied(e); }
        try { info.addEnergyLevelListener(exec, onEnergy); } catch (Exception e) { energy = denied(e); }
        CarDataStore.note(getCarContext(), "opened", "");
    }

    private static String denied(Exception e) {
        Log.w(TAG, "Kunde inte läsa: " + e);
        return e instanceof SecurityException ? "Behörighet saknas – tryck Tillåt" : "Fel: " + e.getClass().getSimpleName();
    }

    private void stop() {
        if (info == null) return;
        try { info.removeMileageListener(onMileage); } catch (Exception ignored) { }
        try { info.removeSpeedListener(onSpeed); } catch (Exception ignored) { }
        try { info.removeEnergyLevelListener(onEnergy); } catch (Exception ignored) { }
    }

    /** Bilen kan skicka ofta – rita om högst varannan sekund (Android Auto begränsar antalet uppdateringar). */
    private void refresh() {
        long now = System.currentTimeMillis();
        if (now - lastInvalidate < 2000) return;
        lastInvalidate = now;
        invalidate();
    }

    private void askPermissions() {
        if (getCarContext().getCarAppApiLevel() < 2) return;
        getCarContext().requestPermissions(PERMISSIONS, (granted, rejected) -> {
            stop();
            start();
            invalidate();
        });
    }

    private static Row row(String title, String text) {
        return new Row.Builder().setTitle(title).addText(text).build();
    }

    @NonNull
    @Override
    public Template onGetTemplate() {
        ItemList list = new ItemList.Builder()
                .addItem(row("Mätarställning", mileage))
                .addItem(row("Hastighet", speed))
                .addItem(row("Bränsle", energy))
                .addItem(row("Bil", model))
                .addItem(row("Drivmedel", profile))
                .build();
        ListTemplate.Builder b = new ListTemplate.Builder()
                .setTitle("Körjournal – bilens data")
                .setHeaderAction(Action.APP_ICON)
                .setSingleList(list);
        if (getCarContext().getCarAppApiLevel() >= 2) {
            b.setActionStrip(new ActionStrip.Builder()
                    .addAction(new Action.Builder()
                            .setTitle("Tillåt")
                            .setOnClickListener(ParkedOnlyOnClickListener.create(this::askPermissions))
                            .build())
                    .build());
        }
        return b.build();
    }
}
