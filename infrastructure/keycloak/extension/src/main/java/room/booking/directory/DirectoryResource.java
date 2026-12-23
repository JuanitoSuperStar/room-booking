package room.booking.directory;

import com.fasterxml.jackson.core.StreamReadFeature;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.json.JsonMapper;
import jakarta.ws.rs.*;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.ext.Provider;
import org.keycloak.authentication.actiontoken.execactions.ExecuteActionsActionToken;
import org.keycloak.common.util.Time;
import org.keycloak.email.EmailException;
import org.keycloak.email.EmailTemplateProvider;
import org.keycloak.models.*;
import org.keycloak.services.managers.AppAuthManager;
import org.keycloak.services.managers.AuthenticationManager;
import org.keycloak.services.resources.LoginActionsService;
import org.keycloak.services.resources.admin.UserResource;
import org.keycloak.userprofile.UserProfile;
import org.keycloak.userprofile.UserProfileContext;
import org.keycloak.userprofile.UserProfileProvider;
import org.keycloak.userprofile.ValidationException;

import java.io.IOException;
import java.util.*;
import java.util.stream.Stream;

@Provider
@Produces(MediaType.APPLICATION_JSON)
public final class DirectoryResource {
    private static final String REALM = "room-booking";
    private static final String APPLICATION = "room-booking-app";
    private static final String WRITER = "room-booking-directory-writer";
    private static final String ACCESS_ROLE = "directory-access";
    private static final String MARKER = "roomBookingOperation";
    private static final String EMPLOYEE = "employee";
    private static final String ADMINISTRATOR = "administrator";
    private static final String VERIFY_EMAIL = "VERIFY_EMAIL";
    private static final String UPDATE_PASSWORD = "UPDATE_PASSWORD";
    private static final List<String> SETUP_ACTIONS = List.of(VERIFY_EMAIL, UPDATE_PASSWORD);
    private static final int EMAIL_LIFESPAN = 900;
    private static final JsonMapper JSON = JsonMapper.builder()
        .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
        .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();

    private final KeycloakSession session;
    private final RealmModel realm;
    private final ClientModel app;
    private final ClientModel realmManagement;
    private final RoleModel employee;
    private final RoleModel administrator;

    public DirectoryResource(KeycloakSession session) {
        this.session = session;
        realm = session.getContext().getRealm();
        if (realm == null || !REALM.equals(realm.getName())) throw new NotFoundException();
        authorize();
        app = realm.getClientByClientId(APPLICATION);
        realmManagement = realm.getClientByClientId("realm-management");
        if (app == null || !app.isEnabled() || realmManagement == null) throw unavailable();
        employee = app.getRole(EMPLOYEE);
        administrator = app.getRole(ADMINISTRATOR);
        if (employee == null || administrator == null || employee.isComposite() || administrator.isComposite()) throw unavailable();
    }

    private void authorize() {
        var auth = new AppAuthManager.BearerTokenAuthenticator(session).setAudience(WRITER).authenticate();
        if (auth == null) throw new NotAuthorizedException("Bearer");
        ClientModel writer = realm.getClientByClientId(WRITER);
        if (writer == null || !writer.isEnabled() || writer.isPublicClient() || !writer.isServiceAccountsEnabled()
            || writer.isStandardFlowEnabled() || writer.isDirectAccessGrantsEnabled() || writer.isImplicitFlowEnabled()
            || writer.isFullScopeAllowed() || !WRITER.equals(auth.token().getIssuedFor()) || auth.client() == null
            || !writer.getId().equals(auth.client().getId())) throw new ForbiddenException();
        UserModel principal = session.users().getServiceAccount(writer);
        RoleModel role = writer.getRole(ACCESS_ROLE);
        var access = auth.token().getResourceAccess(WRITER);
        if (principal == null || auth.user() == null || !principal.isEnabled() || !principal.getId().equals(auth.user().getId())
            || !writer.getId().equals(principal.getServiceAccountClientLink()) || role == null || role.isComposite()
            || !principal.hasDirectRole(role) || access == null || !access.isUserInRole(ACCESS_ROLE)) throw new ForbiddenException();
        ClientModel management = realm.getClientByClientId("realm-management");
        ClientModel application = realm.getClientByClientId(APPLICATION);
        if (management == null || application == null || management.getRolesStream().anyMatch(principal::hasRole)
            || application.getRolesStream().anyMatch(principal::hasRole)) throw new ForbiddenException();
    }

    private record Account(UserModel user, List<String> direct, List<String> effective, String role,
                           List<String> required, String marker, boolean protectedAccount, boolean provisioning) { }

    private Account account(UserModel user) {
        var directMappings = user.getClientRoleMappingsStream(app).toList();
        var direct = directMappings.stream().map(RoleModel::getName).sorted().toList();
        var effective = app.getRolesStream().filter(user::hasRole).map(RoleModel::getName).sorted().toList();
        var required = user.getRequiredActionsStream().sorted().toList();
        String marker = user.getFirstAttribute(MARKER);
        boolean inherited = user.getGroupsStream().anyMatch(this::groupGrantsApplicationRole)
            || user.getRoleMappingsStream().anyMatch(role -> !role.equals(employee) && !role.equals(administrator)
                && (role.hasRole(employee) || role.hasRole(administrator)));
        boolean protectedAccount = user.getServiceAccountClientLink() != null || user.getUsername().startsWith("service-account-")
            || user.isFederated() || realmManagement.getRolesStream().anyMatch(user::hasRole)
            || inherited || directMappings.stream().anyMatch(RoleModel::isComposite) || !direct.equals(effective);
        String role = null;
        if (!protectedAccount && direct.equals(List.of(EMPLOYEE))) role = EMPLOYEE;
        else if (!protectedAccount && direct.equals(List.of(ADMINISTRATOR, EMPLOYEE))) role = ADMINISTRATOR;
        boolean provisioning = !protectedAccount && role == null && direct.isEmpty() && effective.isEmpty()
            && !user.isEnabled() && !user.isEmailVerified() && uuid(marker) && required.containsAll(SETUP_ACTIONS);
        return new Account(user, direct, effective, role, required, marker, protectedAccount || (role == null && !provisioning), provisioning);
    }

    private boolean groupGrantsApplicationRole(GroupModel group) {
        // Also examine ancestors when a directly mapped role is independently
        // inherited from a parent group, so equal direct/effective sets cannot
        // cause an inherited account to be accepted for writes.
        for (GroupModel current = group; current != null; current = current.getParent()) {
            if (current.hasRole(employee) || current.hasRole(administrator)) return true;
        }
        return false;
    }

    private static Map<String, Object> representation(Account account, String lookupUsername, String lookupEmail) {
        var result = new LinkedHashMap<String, Object>();
        UserModel user = account.user();
        boolean hidden = account.protectedAccount();
        result.put("subject", hidden ? "protected" : user.getId());
        result.put("username", hidden ? (lookupUsername == null ? "protected" : lookupUsername) : user.getUsername());
        result.put("firstName", hidden ? null : user.getFirstName());
        result.put("lastName", hidden ? null : user.getLastName());
        result.put("email", hidden ? lookupEmail : user.getEmail());
        result.put("emailVerified", !hidden && user.isEmailVerified());
        result.put("enabled", !hidden && user.isEnabled());
        result.put("role", hidden ? null : account.role());
        result.put("directRoles", hidden ? List.of() : account.direct());
        result.put("effectiveRoles", hidden ? List.of() : account.effective());
        result.put("requiredActions", hidden ? List.of() : account.required());
        result.put("marker", hidden ? null : account.marker());
        result.put("protected", hidden);
        return result;
    }

    @GET @Path("users")
    public Response list() {
        var query = session.getContext().getUri().getQueryParameters();
        if (!Set.of("username", "email", "first", "max").containsAll(query.keySet())
            || query.values().stream().anyMatch(values -> values.size() != 1)) throw invalid();
        String username = query.getFirst("username");
        String email = query.getFirst("email");
        if (username != null && email != null) throw invalid();
        if (username != null && (username.isBlank() || username.length() > 254) || email != null && (email.isBlank() || email.length() > 254)) throw invalid();
        int first = queryInt(query.getFirst("first"), 0, 0, Integer.MAX_VALUE);
        int max = queryInt(query.getFirst("max"), 100, 1, 100);
        var filters = new HashMap<String, String>();
        if (username != null) filters.put(UserModel.USERNAME, username);
        if (email != null) filters.put(UserModel.EMAIL, email);
        if (username != null || email != null) filters.put(UserModel.EXACT, "true");
        try (Stream<UserModel> users = session.users().searchForUserStream(realm, filters)) {
            var page = users.filter(user -> (username == null || username.equalsIgnoreCase(user.getUsername()))
                    && (email == null || email.equalsIgnoreCase(user.getEmail())))
                .map(this::account).filter(entry -> !entry.protectedAccount() || username != null || email != null)
                .skip(first).limit(max).map(entry -> representation(entry, username, email)).toList();
            return ok(page);
        }
    }

    @GET @Path("users/{subject}")
    public Response detail(@PathParam("subject") String subject) {
        noQuery();
        Account entry = lookup(subject);
        if (entry.protectedAccount()) throw new NotFoundException();
        return ok(representation(entry, null, null));
    }

    @POST @Path("users") @Consumes(MediaType.APPLICATION_JSON)
    public Response create(String body) {
        noQuery();
        JsonNode input = input(body, Set.of("username", "firstName", "lastName", "email", "marker"));
        String username = value(input, "username", 3, 80);
        if (!username.matches("[a-z0-9._-]+") || username.startsWith("service-account-")) throw invalid();
        String firstName = value(input, "firstName", 1, 80);
        String lastName = value(input, "lastName", 1, 80);
        String email = email(input);
        String marker = value(input, "marker", 36, 36);
        if (!uuid(marker)) throw invalid();
        requireUnique(username, email, null);
        try (var users = session.users().searchForUserStream(realm, Map.of())) {
            if (users.anyMatch(user -> marker.equalsIgnoreCase(user.getFirstAttribute(MARKER)))) throw conflict();
        }
        try {
            UserProfile profile = session.getProvider(UserProfileProvider.class).create(UserProfileContext.USER_API,
                Map.of(UserModel.USERNAME, username, UserModel.FIRST_NAME, firstName, UserModel.LAST_NAME, lastName, UserModel.EMAIL, email));
            UserModel user = profile.create();
            user.setEnabled(false);
            user.setEmailVerified(false);
            user.setSingleAttribute(MARKER, marker);
            SETUP_ACTIONS.forEach(user::addRequiredAction);
            if (!account(user).provisioning()) throw unavailable();
            return Response.status(201).entity(Map.of("subject", user.getId())).header("Cache-Control", "no-store").build();
        } catch (ModelDuplicateException duplicate) {
            rollback(); throw conflict();
        } catch (ValidationException validation) {
            rollback(); throw invalid();
        } catch (RuntimeException unexpected) {
            rollback(); throw unexpected;
        }
    }

    @PUT @Path("users/{subject}") @Consumes(MediaType.APPLICATION_JSON)
    public Response update(@PathParam("subject") String subject, String body) {
        noQuery();
        Account entry = managed(subject, false);
        JsonNode input = input(body, Set.of("firstName", "lastName", "email", "emailVerified", "requiredActions", "enabled"));
        UserModel user = entry.user();
        if (input.has("enabled")) {
            if (input.size() != 1 || !input.get("enabled").isBoolean()) throw invalid();
            user.setEnabled(input.get("enabled").booleanValue());
            return done();
        }
        if (!EMPLOYEE.equals(entry.role())) throw new ForbiddenException();
        if (!input.has("firstName") && !input.has("lastName") && !input.has("email")) throw invalid();
        var attributes = new HashMap<>(user.getAttributes());
        if (input.has("firstName")) attributes.put(UserModel.FIRST_NAME, List.of(value(input, "firstName", 1, 80)));
        if (input.has("lastName")) attributes.put(UserModel.LAST_NAME, List.of(value(input, "lastName", 1, 80)));
        boolean emailChanged = input.has("email");
        if (emailChanged) {
            String email = email(input);
            // The caller cannot change the address of an active invitation.
            if ((uuid(entry.marker()) && entry.required().contains(UPDATE_PASSWORD)) || email.equalsIgnoreCase(user.getEmail())) throw new ForbiddenException();
            requireUnique(null, email, subject);
            attributes.put(UserModel.EMAIL, List.of(email));
            if (input.has("emailVerified") && (!input.get("emailVerified").isBoolean() || input.get("emailVerified").booleanValue())) throw invalid();
            if (input.has("requiredActions")) {
                var expected = new HashSet<>(entry.required());
                expected.add(VERIFY_EMAIL);
                var provided = new HashSet<String>();
                JsonNode actions = input.get("requiredActions");
                if (!actions.isArray()) throw invalid();
                for (JsonNode action : actions) {
                    if (!action.isTextual() || !provided.add(action.textValue())) throw invalid();
                }
                if (!expected.equals(provided)) throw invalid();
            }
        } else if (input.has("emailVerified") || input.has("requiredActions")) throw invalid();
        try {
            UserProfile profile = session.getProvider(UserProfileProvider.class).create(UserProfileContext.USER_API, attributes, user);
            profile.update(false);
            if (emailChanged) {
                user.setEmailVerified(false);
                user.addRequiredAction(VERIFY_EMAIL);
            }
            return done();
        } catch (ModelDuplicateException duplicate) {
            rollback(); throw conflict();
        } catch (ValidationException validation) {
            rollback(); throw invalid();
        } catch (RuntimeException unexpected) {
            rollback(); throw unexpected;
        }
    }

    @PUT @Path("users/{subject}/role") @Consumes(MediaType.APPLICATION_JSON)
    public Response role(@PathParam("subject") String subject, String body) {
        noQuery();
        JsonNode input = input(body, Set.of("role", "assigned"));
        String role = value(input, "role", 1, 32);
        if (!input.has("assigned") || !input.get("assigned").isBoolean()) throw invalid();
        boolean assigned = input.get("assigned").booleanValue();
        Account entry = managed(subject, true);
        UserModel user = entry.user();
        if (EMPLOYEE.equals(role)) {
            if (!assigned || !entry.provisioning()) throw new ForbiddenException();
            user.grantRole(employee);
        } else if (ADMINISTRATOR.equals(role)) {
            if (entry.provisioning()) throw new ForbiddenException();
            if (assigned) {
                if (!EMPLOYEE.equals(entry.role()) || !user.isEnabled() || !user.isEmailVerified() || !entry.required().isEmpty()) throw new ForbiddenException();
                user.grantRole(administrator);
            } else {
                if (!ADMINISTRATOR.equals(entry.role())) throw new ForbiddenException();
                user.deleteRoleMapping(administrator);
            }
        } else throw new ForbiddenException();
        return done();
    }

    @GET @Path("users/{subject}/sessions")
    public Response sessions(@PathParam("subject") String subject) {
        noQuery();
        return ok(session.sessions().getUserSessionsStream(realm, managed(subject, false).user()).map(UserSessionModel::getId).toList());
    }

    @POST @Path("users/{subject}/logout")
    public Response logout(@PathParam("subject") String subject, String body) {
        noQuery();
        if (body != null && !body.isBlank()) throw invalid();
        UserModel user = managed(subject, false).user();
        session.users().setNotBeforeForUser(realm, user, Time.currentTime());
        session.sessions().getUserSessionsStream(realm, user).toList().forEach(userSession ->
            AuthenticationManager.backchannelLogout(session, realm, userSession, session.getContext().getUri(),
                session.getContext().getConnection(), session.getContext().getRequestHeaders(), true));
        return done();
    }

    @POST @Path("users/{subject}/credential-email") @Consumes(MediaType.APPLICATION_JSON)
    public Response credentialEmail(@PathParam("subject") String subject, String body) {
        noQuery();
        Account entry = managed(subject, false);
        UserModel user = entry.user();
        String purpose = value(input(body, Set.of("purpose")), "purpose", 1, 10);
        if (!EMPLOYEE.equals(entry.role()) || !user.isEnabled() || user.getEmail() == null) throw new ForbiddenException();
        List<String> actions;
        if ("setup".equals(purpose)) {
            if (!uuid(entry.marker()) || !entry.required().contains(UPDATE_PASSWORD)) throw new ForbiddenException();
            actions = SETUP_ACTIONS;
        } else if ("reset".equals(purpose)) {
            if (!user.isEmailVerified() || entry.required().contains(UPDATE_PASSWORD)) throw new ForbiddenException();
            actions = List.of(UPDATE_PASSWORD);
        } else throw invalid();
        var emailParams = UserResource.verifySendEmailParams(session, realm, user, null, null, EMAIL_LIFESPAN);
        var token = new ExecuteActionsActionToken(user.getId(), user.getEmail(), Time.currentTime() + EMAIL_LIFESPAN,
            actions, null, emailParams.getClientId());
        String link = LoginActionsService.actionTokenProcessor(session.getContext().getUri())
            .queryParam("key", token.serialize(session, realm, session.getContext().getUri())).build(realm.getName()).toString();
        try {
            session.getProvider(EmailTemplateProvider.class).setAttribute(Constants.TEMPLATE_ATTR_REQUIRED_ACTIONS, actions)
                .setAttribute(Constants.IGNORE_ACCEPT_LANGUAGE_HEADER, true).setRealm(realm).setUser(user)
                .sendExecuteActions(link, EMAIL_LIFESPAN / 60);
            return done();
        } catch (EmailException error) {
            // Sending may already have reached the SMTP server. Do not leak the
            // recipient, SMTP response, action link, or token into the response.
            throw unavailable();
        }
    }

    private Account lookup(String subject) {
        if (subject == null || subject.isBlank() || subject.length() > 255) throw new NotFoundException();
        UserModel current = session.users().getUserById(realm, subject);
        if (current == null) throw new NotFoundException();
        return account(current);
    }

    private Account managed(String subject, boolean provisioningAllowed) {
        Account entry = lookup(subject);
        if (entry.protectedAccount() || (entry.provisioning() && !provisioningAllowed)) throw new ForbiddenException();
        return entry;
    }

    private void requireUnique(String username, String email, String subject) {
        if (username != null && session.users().getUserByUsername(realm, username) != null) throw conflict();
        if (email != null) {
            try (var users = session.users().searchForUserStream(realm, Map.of(UserModel.EMAIL, email, UserModel.EXACT, "true"))) {
                if (users.anyMatch(user -> email.equalsIgnoreCase(user.getEmail()) && !user.getId().equals(subject))) throw conflict();
            }
        }
    }

    private void noQuery() {
        if (!session.getContext().getUri().getQueryParameters().isEmpty()) throw invalid();
    }

    private void rollback() { session.getTransactionManager().setRollbackOnly(); }

    private static JsonNode input(String body, Set<String> fields) {
        if (body == null || body.length() > 16_384) throw invalid();
        try {
            JsonNode data = JSON.readTree(body);
            if (data == null || !data.isObject() || data.isEmpty()) throw invalid();
            Iterator<String> keys = data.fieldNames();
            while (keys.hasNext()) if (!fields.contains(keys.next())) throw invalid();
            return data;
        } catch (IOException e) { throw invalid(); }
    }

    private static String value(JsonNode input, String key, int min, int max) {
        JsonNode node = input.get(key);
        if (node == null || !node.isTextual()) throw invalid();
        String value = node.textValue();
        if (value.length() < min || value.length() > max || !value.equals(value.trim()) || value.chars().anyMatch(Character::isISOControl)) throw invalid();
        return value;
    }

    private static String email(JsonNode input) {
        String email = value(input, "email", 3, 254);
        if (!email.equals(email.toLowerCase(Locale.ROOT)) || !email.matches("[^\\s@]+@[^\\s@]+\\.[^\\s@]+")) throw invalid();
        return email;
    }

    private static boolean uuid(String value) {
        return value != null && value.matches("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");
    }

    private static int queryInt(String raw, int defaultValue, int min, int max) {
        if (raw == null) return defaultValue;
        try {
            if (!raw.matches("[0-9]+")) throw invalid();
            int value = Integer.parseInt(raw);
            if (value < min || value > max) throw invalid();
            return value;
        } catch (NumberFormatException e) { throw invalid(); }
    }

    private static Response ok(Object value) {
        try {
            // Keycloak's default response serializer omits null map values.
            // Preserve the extension's explicit nullable directory fields.
            return Response.ok(JSON.writeValueAsString(value), MediaType.APPLICATION_JSON_TYPE)
                .header("Cache-Control", "no-store").build();
        } catch (IOException error) {
            throw unavailable();
        }
    }
    private static Response done() { return Response.noContent().header("Cache-Control", "no-store").build(); }
    private static BadRequestException invalid() { return new BadRequestException("Invalid directory request"); }
    private static WebApplicationException conflict() { return new WebApplicationException("Identity conflict", 409); }
    private static WebApplicationException unavailable() { return new WebApplicationException("Directory unavailable", 503); }
}
