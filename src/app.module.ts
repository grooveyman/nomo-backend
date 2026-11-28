import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Client } from 'pg';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ShieldModule } from './shield/shield.module';
import { V1Module } from './v1/v1.module';

/** Creates the Postgres schema the tables live in (TypeORM does not create schemas). */
async function ensureSchema(url: string, schema: string) {
  const client = new Client({ connectionString: url, ssl: { rejectUnauthorized: true } });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema.replace(/"/g, '')}"`);
  } finally {
    await client.end();
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        const url = config.getOrThrow<string>('DATABASE_URL');
        const schema = config.get<string>('DB_SCHEMA') ?? 'mfs';
        try {
          await ensureSchema(url, schema);
        } catch (e) {
          new Logger('Database').error(`Could not create schema "${schema}": ${(e as Error).message}`);
        }
        return {
          type: 'postgres' as const,
          url,
          schema,
          ssl: { rejectUnauthorized: true },
          autoLoadEntities: true,
          synchronize: config.get<string>('DB_SYNCHRONIZE') === 'true',
        };
      },
    }),
    V1Module,
    ShieldModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
