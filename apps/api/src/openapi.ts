import type { INestApplication } from '@nestjs/common'
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger'

export function configureOpenApi(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('Room Booking API')
    .setDescription('HTTP API for the meeting room booking application.')
    .setVersion('1.0')
    .build()

  SwaggerModule.setup('api/docs', app, () => SwaggerModule.createDocument(app, config), {
    jsonDocumentUrl: '/api/openapi.json',
  })
}
