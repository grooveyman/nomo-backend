import { Injectable } from '@nestjs/common';

@Injectable()
export class AppService {
  getHello(): string {
    return 'MoMo Shield API: spot the scam, warn the user, signal the provider, learn the trick.';
  }
}
