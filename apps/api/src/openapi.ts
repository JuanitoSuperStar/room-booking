import type { INestApplication } from '@nestjs/common'
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger'
import { SESSION_COOKIE } from './auth/auth-config'
import { SESSION_SECURITY_SCHEME } from './auth/auth-openapi'

export function configureOpenApi(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('Room Booking API')
    .setDescription('HTTP API for the meeting room booking application.')
    .setVersion('2.1.0')
    .addCookieAuth(SESSION_COOKIE, {
      type: 'apiKey',
      description: 'Sign in on the Room Booking home page to use the HttpOnly session cookie. Open Swagger on the same origin.',
    }, SESSION_SECURITY_SCHEME)
    .build()

  SwaggerModule.setup('api/docs', app, () => SwaggerModule.createDocument(app, config), {
    jsonDocumentUrl: '/api/openapi.json',
  })
}
