package room.booking.directory;

import org.keycloak.Config;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;
import org.keycloak.services.resource.RealmResourceProvider;
import org.keycloak.services.resource.RealmResourceProviderFactory;

public final class DirectoryProviderFactory implements RealmResourceProviderFactory {
    @Override public String getId() { return "room-booking-directory"; }
    @Override public RealmResourceProvider create(KeycloakSession session) {
        return new RealmResourceProvider() {
            @Override public Object getResource() { return new DirectoryResource(session); }
            @Override public void close() { }
        };
    }
    @Override public void init(Config.Scope configuration) { }
    @Override public void postInit(KeycloakSessionFactory factory) { }
    @Override public void close() { }
}
