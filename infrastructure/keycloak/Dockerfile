FROM quay.io/keycloak/keycloak:26.8.3@sha256:d4b6ba7b426d96b94d4b47d631d6eaa435c86a4857785491522aec92c51bc222 AS keycloak
FROM eclipse-temurin:21-jdk@sha256:a23dfdaf46f0fed2a5332565fe504fc02cfe0149ca68f6a58722ab96020cf68d AS compiler
WORKDIR /build
COPY --from=keycloak /opt/keycloak/lib/lib/main/ /keycloak-libs/
COPY extension/src/main/ ./src/
RUN mkdir classes && javac --release 21 -cp '/keycloak-libs/*' -d classes $(find src/java -name '*.java') \
    && cp -R src/resources/. classes/ \
    && jar --create --file room-booking-directory.jar --date=2026-01-01T00:00:00Z -C classes .
FROM keycloak
COPY --from=compiler --chown=keycloak:keycloak /build/room-booking-directory.jar /opt/keycloak/providers/room-booking-directory.jar
