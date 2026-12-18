import { Module, type DynamicModule } from '@nestjs/common'
import { AUTH_CONFIG, type AuthConfig } from './auth-config'
import { AuthController } from './auth.controller'
import { SessionGuard } from './session.guard'
import { AuthStore } from './auth-store'
import { OidcClient } from './oidc-client'

@Module({})
export class AuthModule {
  static register(config: AuthConfig): DynamicModule {
    return {
      module: AuthModule,
      controllers: [AuthController],
      providers: [{ provide: AUTH_CONFIG, useValue: config }, AuthStore, OidcClient, SessionGuard],
    }
  }
}
