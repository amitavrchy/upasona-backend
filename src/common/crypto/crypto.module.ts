import { Global, Module } from '@nestjs/common';
import { CryptoService } from './crypto.service.js';
import { UserKeysService } from './user-keys.service.js';

@Global()
@Module({ providers: [CryptoService, UserKeysService], exports: [CryptoService, UserKeysService] })
export class CryptoModule {}
