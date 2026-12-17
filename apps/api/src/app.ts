import 'reflect-metadata'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppModule } from './app.module'
import { configureOpenApi } from './openapi'

export async function createApp(quiet = false) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: quiet ? false : undefined,
  })
  app.setGlobalPrefix('api')
  configureOpenApi(app)

  const webRoot = resolve(__dirname, '../../web/dist')
  if (existsSync(resolve(webRoot, 'index.html'))) app.useStaticAssets(webRoot)

  return app
}
