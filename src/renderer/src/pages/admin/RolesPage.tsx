/**
 * 角色与按钮级 RBAC 权限点勾选配置页面（见需求第 4 节 & 第 5.7 节）
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Divider,
  Form,
  Input,
  InputNumber,
  List,
  Modal,
  Popconfirm,
  Row,
  Space,
  Tag,
  Typography,
  message,
} from 'antd';
import { PlusOutlined, SaveOutlined, DeleteOutlined } from '@ant-design/icons';
import { bpToFoldString, foldToBp } from '@shared/money';
import {
  PERMISSION_DEFINITIONS,
  PERMISSION_MODULE_LABELS,
  PermissionCode,
  PermissionModule,
} from '@shared/permissions';
import type { RoleDTO } from '@shared/types/domain';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useHasPermission } from '../../components/PermissionGuard';

export const RolesPage: React.FC = () => {
  const canManageRole = useHasPermission('employee.role.manage');

  const [roles, setRoles] = useState<RoleDTO[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<number | null>(null);
  const [checkedPerms, setCheckedPerms] = useState<Set<PermissionCode>>(new Set());
  const [roleName, setRoleName] = useState('');
  const [roleRemark, setRoleRemark] = useState('');
  const [discountFold, setDiscountFold] = useState<number>(10);
  const [saving, setSaving] = useState(false);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createForm] = Form.useForm<{ code: string; name: string; remark: string }>();

  const loadRoles = useCallback(async () => {
    const res = await invokeIpc('role:list');
    if (!res.ok) {
      showAppError(res.error);
      return;
    }
    setRoles(res.data);
    setSelectedRoleId((prev) => {
      const target = res.data.find((r) => r.id === prev) ?? res.data[0];
      if (target) {
        setCheckedPerms(new Set(target.permissionCodes));
        setRoleName(target.name);
        setRoleRemark(target.remark);
        setDiscountFold(target.maxDiscountBp / 1000);
        return target.id;
      }
      return null;
    });
  }, []);

  useEffect(() => {
    let active = true;
    invokeIpc('role:list').then((res) => {
      if (!active) return;
      if (!res.ok) {
        showAppError(res.error);
        return;
      }
      setRoles(res.data);
      const target = res.data[0];
      if (target) {
        setSelectedRoleId(target.id);
        setCheckedPerms(new Set(target.permissionCodes));
        setRoleName(target.name);
        setRoleRemark(target.remark);
        setDiscountFold(target.maxDiscountBp / 1000);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const currentRole = useMemo(
    () => roles.find((r) => r.id === selectedRoleId) ?? null,
    [roles, selectedRoleId],
  );

  const selectRole = (r: RoleDTO): void => {
    setSelectedRoleId(r.id);
    setCheckedPerms(new Set(r.permissionCodes));
    setRoleName(r.name);
    setRoleRemark(r.remark);
    setDiscountFold(r.maxDiscountBp / 1000);
  };

  const groupedPermissions = useMemo(() => {
    const map = new Map<PermissionModule, typeof PERMISSION_DEFINITIONS[number][]>();
    for (const def of PERMISSION_DEFINITIONS) {
      const arr = map.get(def.module) ?? [];
      arr.push(def);
      map.set(def.module, arr);
    }
    return Array.from(map.entries());
  }, []);

  const togglePerm = (code: PermissionCode, checked: boolean): void => {
    setCheckedPerms((prev) => {
      const next = new Set(prev);
      if (checked) next.add(code);
      else next.delete(code);
      return next;
    });
  };

  const toggleModuleAll = (codes: PermissionCode[], checkAll: boolean): void => {
    setCheckedPerms((prev) => {
      const next = new Set(prev);
      for (const c of codes) {
        if (checkAll) next.add(c);
        else next.delete(c);
      }
      return next;
    });
  };

  const handleSaveRole = async (): Promise<void> => {
    if (!currentRole) return;
    setSaving(true);
    const res = await invokeIpc('role:save', {
      id: currentRole.id,
      code: currentRole.code,
      name: roleName.trim() || currentRole.name,
      maxDiscountBp: foldToBp(discountFold),
      remark: roleRemark,
      permissionCodes: Array.from(checkedPerms),
    });
    setSaving(false);

    if (!res.ok) {
      showAppError(res.error);
      return;
    }
    message.success(`角色「${res.data.name}」权限配置已保存`);
    loadRoles();
  };

  const handleCreateCustomRole = async (): Promise<void> => {
    try {
      const vals = await createForm.validateFields();
      const res = await invokeIpc('role:save', {
        code: vals.code,
        name: vals.name,
        maxDiscountBp: 9500,
        remark: vals.remark ?? '',
        permissionCodes: ['pos.access', 'pos.checkout'],
      });
      if (!res.ok) {
        showAppError(res.error);
        return;
      }
      message.success(`自定义角色「${res.data.name}」已创建`);
      setCreateModalOpen(false);
      createForm.resetFields();
      await loadRoles();
      selectRole(res.data);
    } catch {
      // 忽略表单校验错误
    }
  };

  const handleDeleteRole = async (roleId: number): Promise<void> => {
    const res = await invokeIpc('role:delete', { roleId });
    if (!res.ok) {
      showAppError(res.error);
      return;
    }
    message.success('自定义角色已删除');
    setSelectedRoleId(null);
    loadRoles();
  };

  const isOwnerRole = currentRole?.code === 'owner';
  const readonly = !canManageRole || isOwnerRole;

  return (
    <Row gutter={16}>
      {/* 左侧角色列表 */}
      <Col span={7}>
        <Card
          title="系统角色列表"
          extra={
            canManageRole && (
              <Button
                type="primary"
                size="small"
                icon={<PlusOutlined />}
                onClick={() => setCreateModalOpen(true)}
              >
                新增角色
              </Button>
            )
          }
          styles={{ body: { padding: 8 } }}
        >
          <List
            dataSource={roles}
            renderItem={(r) => {
              const active = r.id === selectedRoleId;
              return (
                <List.Item
                  onClick={() => selectRole(r)}
                  style={{
                    cursor: 'pointer',
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: active ? '#e6f4ff' : 'transparent',
                    border: active ? '1px solid #91caff' : '1px solid transparent',
                    marginBottom: 4,
                  }}
                >
                  <div style={{ width: '100%' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong>{r.name}</strong>
                      <Space size={4}>
                        {r.isSystem ? <Tag color="blue">内置</Tag> : <Tag>自定义</Tag>}
                        <Tag>{r.employeeCount ?? 0}人</Tag>
                      </Space>
                    </div>
                    <div style={{ fontSize: 12, color: '#6b7280', marginTop: 4 }}>
                      编码：{r.code} · 默认折扣上限：{bpToFoldString(r.maxDiscountBp)}
                    </div>
                  </div>
                </List.Item>
              );
            }}
          />
        </Card>
      </Col>

      {/* 右侧权限矩阵 */}
      <Col span={17}>
        {currentRole && (
          <Card
            title={`权限配置 — ${currentRole.name}`}
            extra={
              <Space>
                {!currentRole.isSystem && canManageRole && (
                  <Popconfirm
                    title="确定删除该自定义角色吗？"
                    onConfirm={() => handleDeleteRole(currentRole.id)}
                  >
                    <Button danger icon={<DeleteOutlined />}>
                      删除角色
                    </Button>
                  </Popconfirm>
                )}
                {canManageRole && !isOwnerRole && (
                  <Button
                    type="primary"
                    icon={<SaveOutlined />}
                    loading={saving}
                    onClick={handleSaveRole}
                  >
                    保存权限配置
                  </Button>
                )}
              </Space>
            }
          >
            {isOwnerRole && (
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 14 }}
                message="超级管理员（店主）默认锁定拥有全部 73 项权限且无折扣限制，无需手动删减。"
              />
            )}
            {!canManageRole && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 14 }}
                message="您当前为只读查看模式，修改角色权限需要「管理角色与权限分配」权限。"
              />
            )}

            <Row gutter={16} style={{ marginBottom: 12 }}>
              <Col span={8}>
                <Typography.Text strong>角色名称：</Typography.Text>
                <Input
                  value={roleName}
                  disabled={readonly}
                  onChange={(e) => setRoleName(e.target.value)}
                  style={{ marginTop: 4 }}
                />
              </Col>
              <Col span={8}>
                <Typography.Text strong>默认最大折扣（折）：</Typography.Text>
                <div style={{ marginTop: 4 }}>
                  <InputNumber
                    min={0}
                    max={10}
                    step={0.5}
                    precision={1}
                    disabled={readonly}
                    value={discountFold}
                    onChange={(v) => setDiscountFold(v ?? 10)}
                    style={{ width: 130 }}
                  />
                  <Tag color="orange" style={{ marginLeft: 8 }}>
                    {bpToFoldString(foldToBp(discountFold))}
                  </Tag>
                </div>
              </Col>
              <Col span={8}>
                <Typography.Text strong>角色备注：</Typography.Text>
                <Input
                  value={roleRemark}
                  disabled={readonly}
                  onChange={(e) => setRoleRemark(e.target.value)}
                  style={{ marginTop: 4 }}
                />
              </Col>
            </Row>

            <Divider style={{ margin: '12px 0' }} />

            <div style={{ maxHeight: 'calc(100vh - 330px)', overflowY: 'auto', paddingRight: 6 }}>
              {groupedPermissions.map(([mod, defs]) => {
                const modCodes = defs.map((d) => d.code);
                const checkedCount = modCodes.filter((c) => checkedPerms.has(c)).length;
                const allChecked = checkedCount === modCodes.length;
                const indeterminate = checkedCount > 0 && checkedCount < modCodes.length;

                return (
                  <div
                    key={mod}
                    style={{
                      marginBottom: 16,
                      padding: '10px 14px',
                      background: '#fafafa',
                      borderRadius: 8,
                      border: '1px solid #f0f0f0',
                    }}
                  >
                    <div style={{ marginBottom: 8 }}>
                      <Checkbox
                        disabled={readonly}
                        checked={allChecked}
                        indeterminate={indeterminate}
                        onChange={(e) => toggleModuleAll(modCodes, e.target.checked)}
                      >
                        <Typography.Text strong style={{ fontSize: 15 }}>
                          {PERMISSION_MODULE_LABELS[mod]}（{checkedCount}/{modCodes.length}）
                        </Typography.Text>
                      </Checkbox>
                    </div>
                    <Row gutter={[12, 8]}>
                      {defs.map((d) => (
                        <Col span={8} key={d.code}>
                          <Checkbox
                            disabled={readonly}
                            checked={checkedPerms.has(d.code)}
                            onChange={(e) => togglePerm(d.code, e.target.checked)}
                          >
                            <span>{d.name}</span>
                            {d.allowSupervisorOverride && (
                              <Tag color="gold" style={{ marginLeft: 4, fontSize: 11 }}>
                                可授权
                              </Tag>
                            )}
                          </Checkbox>
                        </Col>
                      ))}
                    </Row>
                  </div>
                );
              })}
            </div>
          </Card>
        )}
      </Col>

      <Modal
        open={createModalOpen}
        title="新增自定义角色"
        okText="创建角色"
        onOk={handleCreateCustomRole}
        onCancel={() => setCreateModalOpen(false)}
      >
        <Form form={createForm} layout="vertical">
          <Form.Item
            name="code"
            label="角色英文编码（唯一，如 senior_cashier）"
            rules={[
              { required: true, message: '请输入角色编码' },
              { pattern: /^[a-z0-9_]+$/, message: '仅限小写字母、数字和下划线' },
            ]}
          >
            <Input placeholder="senior_cashier" />
          </Form.Item>
          <Form.Item
            name="name"
            label="角色中文名称"
            rules={[{ required: true, message: '请输入角色名称' }]}
          >
            <Input placeholder="例如：高级收银领班" />
          </Form.Item>
          <Form.Item name="remark" label="备注说明">
            <Input placeholder="选填" />
          </Form.Item>
        </Form>
      </Modal>
    </Row>
  );
};
