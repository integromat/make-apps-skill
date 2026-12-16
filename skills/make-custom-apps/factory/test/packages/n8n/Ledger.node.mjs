// Reviewed, synthetic n8n declaration. The factory reads it as source text.
export class Ledger {
  description = {
    displayName: 'Ledger',
    name: 'ledger',
    group: ['transform'],
    version: 1,
    defaults: { name: 'Ledger' },
    inputs: ['main'],
    outputs: ['main'],
    credentials: [{ name: 'ledgerApi', required: true }],
    requestDefaults: { baseURL: 'https://ledger.example.test/v1' },
    properties: [
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        default: 'getRecord',
        options: [
          {
            name: 'Get Record',
            value: 'getRecord',
            routing: {
              request: { method: 'GET', url: '=/records/{{encodeURIComponent($parameter.id)}}' },
            },
          },
          {
            name: 'Create Record',
            value: 'createRecord',
            routing: { request: { method: 'POST', url: '/records' } },
          },
        ],
      },
      {
        displayName: 'Record ID',
        name: 'id',
        type: 'string',
        default: '',
        required: true,
        displayOptions: { show: { operation: ['getRecord'] } },
      },
      {
        displayName: 'Include Details',
        name: 'detail',
        type: 'boolean',
        default: false,
        required: true,
        displayOptions: { show: { operation: ['getRecord'] } },
        routing: { send: { type: 'query', property: 'detail' } },
      },
      {
        displayName: 'Name',
        name: 'name',
        type: 'string',
        default: '',
        required: true,
        displayOptions: { show: { operation: ['createRecord'] } },
        routing: { send: { type: 'body', property: 'name' } },
      },
      {
        displayName: 'Active',
        name: 'active',
        type: 'boolean',
        default: false,
        required: true,
        displayOptions: { show: { operation: ['createRecord'] } },
        routing: { send: { type: 'body', property: 'active' } },
      },
      {
        displayName: 'Count',
        name: 'count',
        type: 'number',
        default: 0,
        required: true,
        displayOptions: { show: { operation: ['createRecord'] } },
        routing: { send: { type: 'body', property: 'count' } },
      },
    ],
  };
}
