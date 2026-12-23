import { Module, type DynamicModule } from '@nestjs/common'
import { AUTH_CONFIG, type AuthConfig } from './auth-config'
import { AuthController } from './auth.controller'
import { SessionGuard } from './session.guard'
import { AuthStore } from './auth-store'
import { OidcClient } from './oidc-client'
import { KeycloakReader } from './keycloak-reader'
import { SessionAccess } from './session-access'
import { AdminController, AdministratorGuard } from './admin.controller'

@Module({})
export class AuthModule {
  static register(config: AuthConfig): DynamicModule {
    return {
      module: AuthModule,
      global: true,
      controllers: [AuthController, AdminController],
      providers: [{ provide: AUTH_CONFIG, useValue: config }, AuthStore, OidcClient, KeycloakReader, SessionAccess, SessionGuard, AdministratorGuard],
      exports: [AUTH_CONFIG, AuthStore, SessionAccess, SessionGuard, AdministratorGuard],
    }
  }
}
