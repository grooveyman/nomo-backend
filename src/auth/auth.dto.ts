import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { USER_ROLES, type UserRole } from '../shield/entities';

export class LoginDto {
  @ApiProperty({ example: 'admin@momoshield.app' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'change-me-now', minLength: 8 })
  @IsString()
  @MinLength(8)
  password: string;
}

export class UserDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'ama@csa.gov.gh' }) email: string;
  @ApiProperty({ example: 'Ama Mensah' }) name: string;
  @ApiProperty({ enum: USER_ROLES, example: 'reviewer' }) role: UserRole;
  @ApiPropertyOptional({ example: 'CSA', nullable: true, type: String }) organisation: string | null;
  @ApiProperty() active: boolean;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' }) lastLoginAt: Date | null;
  @ApiProperty({ format: 'date-time' }) createdAt: Date;
}

export class LoginResponseDto {
  @ApiProperty({ description: 'JWT. Send as `Authorization: Bearer <token>` on every dashboard request.' })
  accessToken: string;

  @ApiProperty({ example: 43200, description: 'Seconds until the token expires.' })
  expiresIn: number;

  @ApiProperty({ type: UserDto }) user: UserDto;
}

export class CreateUserDto {
  @ApiProperty({ example: 'kofi@mtn.com.gh' }) @IsEmail() email: string;
  @ApiProperty({ example: 'Kofi Asare' }) @IsString() @MaxLength(100) name: string;
  @ApiProperty({ enum: USER_ROLES, example: 'partner' }) @IsIn(USER_ROLES) role: UserRole;
  @ApiPropertyOptional({ example: 'MTN', description: 'For partners: the telco or agency they belong to.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  organisation?: string;
  @ApiProperty({ minLength: 8, example: 'a-strong-password' }) @IsString() @MinLength(8) password: string;
}

export class UpdateUserDto {
  @ApiPropertyOptional({ example: 'Kofi Asare' }) @IsOptional() @IsString() @MaxLength(100) name?: string;
  @ApiPropertyOptional({ enum: USER_ROLES }) @IsOptional() @IsIn(USER_ROLES) role?: UserRole;
  @ApiPropertyOptional({ example: 'MTN' }) @IsOptional() @IsString() @MaxLength(100) organisation?: string;
  @ApiPropertyOptional({ description: 'Set false to stop the user signing in.' }) @IsOptional() @IsBoolean() active?: boolean;
  @ApiPropertyOptional({ minLength: 8 }) @IsOptional() @IsString() @MinLength(8) password?: string;
}
