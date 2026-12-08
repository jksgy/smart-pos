/**
 * 第 10 阶段：局域网一主多副协同模式配置与操作 Zod 校验 Schema
 */

import { z } from 'zod';

const terminalCodeRegex = /^[A-Za-z0-9]{2}$/;

export const switchTerminalModeSchema = z.object({
  mode: z.enum(['standalone', 'host', 'client']),
  terminalCode: z
    .string()
    .trim()
    .regex(terminalCodeRegex, '收银机编号必须为 2 位字母或数字（如 01、02）'),
  terminalName: z.string().trim().min(1, '收银机名称不能为空').max(40),
});
export type SwitchTerminalModeInput = z.infer<typeof switchTerminalModeSchema>;

export const updateLanHostConfigSchema = z.object({
  httpPort: z.number().int().min(1024).max(65535).default(18900),
  udpDiscoveryPort: z.number().int().min(1024).max(65535).default(18901),
  sharedSecret: z.string().trim().min(6, '共享通信密钥长度至少 6 位').max(128),
  allowClientAdmin: z.boolean().default(false),
});
export type UpdateLanHostConfigInput = z.infer<typeof updateLanHostConfigSchema>;

export const approveLanPeerSchema = z.object({
  terminalId: z.number().int().positive(),
  approved: z.boolean(),
  enabled: z.boolean().default(true),
});
export type ApproveLanPeerInput = z.infer<typeof approveLanPeerSchema>;

export const updateLanClientConfigSchema = z.object({
  hostIp: z.string().trim().min(1, '请输入主机局域网 IP 地址').max(100),
  hostPort: z.number().int().min(1024).max(65535).default(18900),
  udpDiscoveryPort: z.number().int().min(1024).max(65535).default(18901),
  sharedSecret: z.string().trim().min(6, '请输入主机共享通信密钥').max(128),
  clientCode: z
    .string()
    .trim()
    .regex(terminalCodeRegex, '副机编号必须为 2 位字母或数字（如 02、03）'),
  clientName: z.string().trim().min(1, '副机名称不能为空').max(40),
  syncIntervalSec: z.number().int().min(5).max(600).default(15),
});
export type UpdateLanClientConfigInput = z.infer<typeof updateLanClientConfigSchema>;

export const discoverLanHostsSchema = z.object({
  udpDiscoveryPort: z.number().int().min(1024).max(65535).default(18901),
  timeoutMs: z.number().int().min(300).max(5000).default(1200),
});
export type DiscoverLanHostsInput = z.infer<typeof discoverLanHostsSchema>;
