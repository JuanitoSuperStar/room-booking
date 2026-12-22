import { Module } from '@nestjs/common'
import { UsersController } from './users.controller'
import { KeycloakDirectory } from './keycloak-directory'
import { ManagementRepository } from './management-repository'
import { UserManagementService } from './user-management.service'

@Module({
  controllers: [UsersController],
  providers: [KeycloakDirectory, ManagementRepository, UserManagementService],
})
export class AdminModule {}
