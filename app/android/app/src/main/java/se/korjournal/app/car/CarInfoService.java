package se.korjournal.app.car;

import android.content.Intent;

import androidx.annotation.NonNull;
import androidx.car.app.CarAppService;
import androidx.car.app.Screen;
import androidx.car.app.Session;
import androidx.car.app.validation.HostValidator;

/**
 * Körjournalen på bilens skärm (Android Auto). Än så länge en testvy som visar vilken data bilen
 * delar – mätarställning, hastighet, bränsle och modell – så att vi kan se vad som går att använda.
 */
public final class CarInfoService extends CarAppService {
    @NonNull
    @Override
    public HostValidator createHostValidator() {
        // Appen installeras utanför Google Play och visar bara bilens egen data.
        return HostValidator.ALLOW_ALL_HOSTS_VALIDATOR;
    }

    @NonNull
    @Override
    public Session onCreateSession() {
        return new Session() {
            @NonNull
            @Override
            public Screen onCreateScreen(@NonNull Intent intent) {
                return new CarInfoScreen(getCarContext());
            }
        };
    }
}
