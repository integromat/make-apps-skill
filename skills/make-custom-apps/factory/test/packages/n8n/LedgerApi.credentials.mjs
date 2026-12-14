export class LedgerApi {
  name = 'ledgerApi';
  displayName = 'Ledger API';
  properties = [{ name: 'apiKey', type: 'string', typeOptions: { password: true }, default: '' }];
  authenticate = {
    type: 'generic',
    properties: { headers: { Authorization: '=Bearer {{$credentials.apiKey}}' } },
  };
}
