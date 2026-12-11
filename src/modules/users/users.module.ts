import { Global, Module } from '@nestjs/common';
import { AdminAuditController, AdminUsersController } from './admin-users.controller.js';
import { MeController } from './me.controller.js';
import { UsersRepository } from './users.repository.js';

@Global()
@Module({
  controllers: [MeController, AdminUsersController, AdminAuditController],
  providers: [UsersRepository],
  exports: [UsersRepository],
})
export class UsersModule {}
