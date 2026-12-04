/**
 * 敏感操作审计日志查询页面（见需求第 3.11 节 & 第 5.6.13 节）
 * 记录谁、何时、在哪台机器、授权人是谁、操作前值与操作后值对比
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Button, Card, Input, Modal, Select, Space, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ReloadOutlined, EyeOutlined } from '@ant-design/icons';
import type { OperationLogDTO } from '@shared/types/domain';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../api/ipc-client';

function formatJsonPretty(raw: string | null): string {
  if (!raw) return '（无）';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export const AuditLogsPage: React.FC = () => {
  const [items, setItems] = useState<OperationLogDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [moduleFilter, setModuleFilter] = useState('all');
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [detailRow, setDetailRow] = useState<OperationLogDTO | null>(null);

  const fetchLogs = useCallback(async (p = 1, mod = 'all', kw = '') => {
    const res = await invokeIpc('audit:queryLogs', {
      page: p,
      pageSize: 15,
      module: mod,
      keyword: kw,
    });
    setLoading(false);
    if (!res.ok) {
      showAppError(res.error);
      return;
    }
    setItems(res.data.items);
    setTotal(res.data.total);
    setPage(res.data.page);
  }, []);

  const loadLogs = useCallback(
    async (p = 1, mod = 'all', kw = '') => {
      setLoading(true);
      await fetchLogs(p, mod, kw);
    },
    [fetchLogs],
  );

  useEffect(() => {
    let active = true;
    invokeIpc('audit:queryLogs', {
      page: 1,
      pageSize: 15,
      module: moduleFilter,
      keyword,
    }).then((res) => {
      if (!active) return;
      setLoading(false);
      if (!res.ok) {
        showAppError(res.error);
        return;
      }
      setItems(res.data.items);
      setTotal(res.data.total);
      setPage(res.data.page);
    });
    return () => {
      active = false;
    };
  }, [moduleFilter, keyword]);

  const columns: ColumnsType<OperationLogDTO> = [
    { title: '时间', dataIndex: 'createdAt', width: 175, render: (v: number) => formatDateTime(v) },
    {
      title: '模块',
      dataIndex: 'module',
      width: 95,
      render: (m: string) => <Tag color="blue">{m}</Tag>,
    },
    { title: '动作标识', dataIndex: 'action', width: 210, render: (v: string) => <code>{v}</code> },
    { title: '操作员工', dataIndex: 'operatorName', width: 120, render: (v: string | null) => v ?? '-' },
    {
      title: '授权人',
      dataIndex: 'authorizerName',
      width: 120,
      render: (v: string | null) => (v ? <Tag color="gold">{v}</Tag> : '-'),
    },
    { title: '收银机', dataIndex: 'terminalCode', width: 85, render: (v: string | null) => v ?? '-' },
    { title: '原因 / 备注', dataIndex: 'reason', ellipsis: true, render: (v: string | null) => v || '-' },
    {
      title: '变更详情',
      key: 'detail',
      width: 100,
      render: (_, row) => (
        <Button size="small" icon={<EyeOutlined />} onClick={() => setDetailRow(row)}>
          查看前后值
        </Button>
      ),
    },
  ];

  return (
    <Card styles={{ body: { padding: '16px 20px' } }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 14 }}>
        <Space>
          <Select
            value={moduleFilter}
            onChange={(v) => setModuleFilter(v)}
            style={{ width: 150 }}
            options={[
              { value: 'all', label: '全部业务模块' },
              { value: 'pos', label: '收银前台 (pos)' },
              { value: 'employee', label: '员工与权限' },
              { value: 'setting', label: '系统设置' },
              { value: 'system', label: '数据管理' },
            ]}
          />
          <Input.Search
            allowClear
            placeholder="搜索操作人、动作或原因"
            onSearch={(v) => setKeyword(v)}
            style={{ width: 260 }}
          />
        </Space>
        <Button icon={<ReloadOutlined />} onClick={() => loadLogs(page, moduleFilter, keyword)}>
          刷新日志
        </Button>
      </div>

      <Table
        rowKey="id"
        loading={loading}
        columns={columns}
        dataSource={items}
        size="small"
        pagination={{
          current: page,
          pageSize: 15,
          total,
          onChange: (p) => loadLogs(p, moduleFilter, keyword),
        }}
      />

      <Modal
        open={Boolean(detailRow)}
        title={`审计详情 #${detailRow?.id ?? ''} — ${detailRow?.action ?? ''}`}
        onCancel={() => setDetailRow(null)}
        footer={<Button type="primary" onClick={() => setDetailRow(null)}>关闭</Button>}
        width={720}
      >
        {detailRow && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <Typography.Text strong>修改前 (beforeValue)：</Typography.Text>
              <pre className="receipt-preview-box" style={{ marginTop: 6 }}>
                {formatJsonPretty(detailRow.beforeValue)}
              </pre>
            </div>
            <div>
              <Typography.Text strong>修改后 (afterValue)：</Typography.Text>
              <pre className="receipt-preview-box" style={{ marginTop: 6 }}>
                {formatJsonPretty(detailRow.afterValue)}
              </pre>
            </div>
          </div>
        )}
      </Modal>
    </Card>
  );
};
