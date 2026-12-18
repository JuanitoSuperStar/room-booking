import { Module, type DynamicModule } from '@nestjs/common'
import { RoomsModule } from './rooms/rooms.module'
import { HealthController } from './health/health.controller'

@Module({
  controllers: [HealthController],
})
export class AppModule {
  static register(auth?: DynamicModule): DynamicModule {
    return { module: AppModule, imports: auth ? [auth, RoomsModule] : [] }
  }
}
