import { Injectable } from '@nestjs/common';

/** A feature that holds personal data: it can export it and list stored files to delete. */
export interface PersonalDataProvider {
  name: string;
  export(userId: string): Promise<unknown>;
  /** Storage keys owned by the user (deleted with the account). Rows go via ON DELETE CASCADE. */
  storageKeys?(userId: string): Promise<string[]>;
}

@Injectable()
export class PrivacyRegistry {
  private readonly providers: PersonalDataProvider[] = [];
  register(p: PersonalDataProvider) {
    this.providers.push(p);
  }
  all() {
    return this.providers;
  }
}
