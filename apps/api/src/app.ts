import 'reflect-metadata'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppModule } from './app.module'
import { AuthModule } from './auth/auth.module'
import { AuthStore } from './auth/auth-store'
import type { AuthConfig } from './auth/auth-config'
import { configureOpenApi } from './openapi'

export async function createApp(quiet = false, authConfig?: AuthConfig) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(authConfig && AuthModule.register(authConfig)), {
    logger: quiet ? false : undefined,
  })
  app.setGlobalPrefix('api')
  if (authConfig) {
    if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY)
    app.use(app.get(AuthStore).middleware())
  }
  configureOpenApi(app)

  const webRoot = resolve(__dirname, '../../web/dist')
  if (existsSync(resolve(webRoot, 'index.html'))) app.useStaticAssets(webRoot)

  return app
}
