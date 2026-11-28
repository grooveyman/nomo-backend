import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DashboardUser } from '../shield/entities';
import { CreateUserDto, UpdateUserDto } from './auth.dto';
import { AuthUser } from './auth.guard';
import { hashPassword, verifyPassword } from './password';

export const TOKEN_TTL_SECONDS = 12 * 60 * 60;

function publicUser(u: DashboardUser) {
  const { passwordHash: _omit, ...rest } = u as DashboardUser & { passwordHash?: string };
  return rest;
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly log = new Logger('Auth');

  constructor(
    @InjectRepository(DashboardUser) private readonly users: Repository<DashboardUser>,
    private readonly jwt: JwtService,
  ) {}

  /** Creates the first admin from ADMIN_EMAIL / ADMIN_PASSWORD when there are no users yet. */
  async onModuleInit() {
    try {
      if ((await this.users.count()) > 0) return;
      const email = process.env.ADMIN_EMAIL;
      const password = process.env.ADMIN_PASSWORD;
      if (!email || !password) {
        this.log.warn('No dashboard users. Set ADMIN_EMAIL and ADMIN_PASSWORD to create the first admin.');
        return;
      }
      await this.users.save(
        this.users.create({
          email: email.toLowerCase(),
          name: 'Administrator',
          role: 'admin',
          passwordHash: await hashPassword(password),
        }),
      );
      this.log.log(`Created first admin ${email}`);
    } catch (e) {
      this.log.error(`Admin bootstrap failed: ${(e as Error).message}`);
    }
  }

  async login(email: string, password: string) {
    const user = await this.users
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('LOWER(u.email) = LOWER(:email)', { email })
      .getOne();
    if (!user || !user.active || !(await verifyPassword(password, user.passwordHash))) {
      throw new UnauthorizedException('Wrong e-mail or password');
    }
    user.lastLoginAt = new Date();
    await this.users.update(user.id, { lastLoginAt: user.lastLoginAt });
    const accessToken = await this.jwt.signAsync(
      { sub: user.id, email: user.email, name: user.name, role: user.role },
      { expiresIn: TOKEN_TTL_SECONDS },
    );
    return { accessToken, expiresIn: TOKEN_TTL_SECONDS, user: publicUser(user) };
  }

  async me(actor: AuthUser) {
    const u = await this.users.findOne({ where: { id: actor.id } });
    if (!u) throw new UnauthorizedException();
    return publicUser(u);
  }

  list() {
    return this.users.find({ order: { createdAt: 'ASC' } });
  }

  async create(dto: CreateUserDto) {
    const email = dto.email.toLowerCase();
    if (await this.users.findOne({ where: { email } })) throw new ConflictException('A user with this e-mail exists');
    const saved = await this.users.save(
      this.users.create({
        email,
        name: dto.name,
        role: dto.role,
        organisation: dto.organisation ?? null,
        passwordHash: await hashPassword(dto.password),
      }),
    );
    return publicUser(saved);
  }

  async update(id: string, dto: UpdateUserDto, actor: AuthUser) {
    const u = await this.users.findOne({ where: { id } });
    if (!u) throw new NotFoundException('User not found');
    if (id === actor.id && (dto.active === false || (dto.role && dto.role !== 'admin'))) {
      throw new BadRequestException('You cannot deactivate or demote yourself');
    }
    if (dto.name !== undefined) u.name = dto.name;
    if (dto.role !== undefined) u.role = dto.role;
    if (dto.organisation !== undefined) u.organisation = dto.organisation;
    if (dto.active !== undefined) u.active = dto.active;
    const changes: Partial<DashboardUser> = { name: u.name, role: u.role, organisation: u.organisation, active: u.active };
    if (dto.password) changes.passwordHash = await hashPassword(dto.password);
    await this.users.update(id, changes);
    return publicUser({ ...u, ...changes } as DashboardUser);
  }

  async remove(id: string, actor: AuthUser) {
    if (id === actor.id) throw new BadRequestException('You cannot remove yourself');
    const res = await this.users.delete(id);
    if (!res.affected) throw new NotFoundException('User not found');
  }
}
