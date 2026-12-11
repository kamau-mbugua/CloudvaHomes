import { ipAllowed } from './callback-ips.js';
import { buildB2bRequestBody } from './daraja.client.js';
import {
  darajaTimestamp,
  kesToCents,
  normalizeAccountRef,
  parseB2cResult,
  parseC2bConfirmation,
  parseDarajaTime,
  parseStkCallback,
  stkPassword,
  stkStateFor,
} from './daraja.js';

describe('Daraja helpers', () => {
  it('formats and parses Nairobi timestamps', () => {
    expect(darajaTimestamp(new Date('2026-10-27T11:30:15Z'))).toBe('20261027143015');
    expect(parseDarajaTime('20261027143015').toISOString()).toBe('2026-10-27T11:30:15.000Z');
    expect(() => parseDarajaTime('2026')).toThrow();
  });

  it('builds the STK password', () => {
    expect(stkPassword('174379', 'key', '20261027143015')).toBe(
      Buffer.from('174379key20261027143015').toString('base64'),
    );
  });

  it('converts shillings without floats and normalises references', () => {
    expect(kesToCents('10.00')).toBe(1000n);
    expect(kesToCents(25000)).toBe(2500000n);
    expect(normalizeAccountRef(' klc-a4 ')).toBe('KLCA4');
  });

  it('parses STK callbacks', () => {
    const ok = parseStkCallback({
      Body: {
        stkCallback: {
          MerchantRequestID: 'm1',
          CheckoutRequestID: 'ws_CO_1',
          ResultCode: 0,
          ResultDesc: 'The service request is processed successfully.',
          CallbackMetadata: {
            Item: [
              { Name: 'Amount', Value: 1500 },
              { Name: 'MpesaReceiptNumber', Value: 'TEST000001' },
              { Name: 'TransactionDate', Value: 20261027143015 },
              { Name: 'PhoneNumber', Value: 254700000001 },
            ],
          },
        },
      },
    });
    expect(ok).toMatchObject({
      checkoutRequestId: 'ws_CO_1',
      resultCode: '0',
      receipt: 'TEST000001',
      amount: 150000n,
      phone: '+254700000001',
    });
    const cancelled = parseStkCallback({
      Body: {
        stkCallback: {
          CheckoutRequestID: 'ws_CO_2',
          ResultCode: 1032,
          ResultDesc: 'Request cancelled by user',
        },
      },
    });
    expect(cancelled).toMatchObject({ resultCode: '1032', receipt: null });
    expect(stkStateFor('1032')).toBe('CANCELLED');
    expect(stkStateFor('1037')).toBe('TIMEOUT');
    expect(stkStateFor('2001')).toBe('FAILED');
    expect(parseStkCallback({})).toBeNull();
  });

  it('parses C2B confirmations, dropping masked phone numbers', () => {
    const c = parseC2bConfirmation({
      TransID: 'TEST000002',
      TransTime: '20261027143015',
      TransAmount: '25000.00',
      BusinessShortCode: '600000',
      BillRefNumber: 'T00001',
      MSISDN: '2547 ***** 001',
      FirstName: 'Pat',
      LastName: 'Payer',
    });
    expect(c).toMatchObject({
      receipt: 'TEST000002',
      amount: 2500000n,
      accountRef: 'T00001',
      phone: null,
      payerName: 'Pat Payer',
    });
    expect(
      parseC2bConfirmation({
        TransID: 'X',
        TransAmount: '1',
        TransTime: '20261027143015',
        MSISDN: '254700000001',
      })?.phone,
    ).toBe('+254700000001');
  });

  it('checks callback addresses', () => {
    expect(ipAllowed('::ffff:196.201.214.200', ['196.201.214.200'])).toBe(true);
    expect(ipAllowed('10.0.0.1', ['196.201.214.200'])).toBe(false);
    expect(ipAllowed(undefined, ['x'])).toBe(false);
  });

  // Phase 23, slice 8 — Unit test 1: B2B request body + B2B result parser
  it('slice 8 (1). builds B2B BusinessPayBill request body and parses B2B Amount & TransactionID', () => {
    const body = buildB2bRequestBody({
      initiatorName: 'hodi_init',
      securityCredential: 'enc-cred',
      shortcode: '600111',
      paybill: '522522',
      accountReference: 'KODIADV-01',
      amountKes: 25000,
      remarks: 'REM-2027-000001 2027-01 KodiAdvance',
      resultUrl: 'https://api.kodihq.co.ke/api/v1/hooks/payout/tok/result',
      timeoutUrl: 'https://api.kodihq.co.ke/api/v1/hooks/payout/tok/timeout',
    });

    expect(body).toEqual({
      Initiator: 'hodi_init',
      SecurityCredential: 'enc-cred',
      CommandID: 'BusinessPayBill',
      SenderIdentifierType: '4',
      RecieverIdentifierType: '4',
      Amount: 25000,
      PartyA: '600111',
      PartyB: '522522',
      AccountReference: 'KODIADV-01',
      Remarks: 'REM-2027-000001 2027-01 KodiAdvance',
      QueueTimeOutURL: 'https://api.kodihq.co.ke/api/v1/hooks/payout/tok/timeout',
      ResultURL: 'https://api.kodihq.co.ke/api/v1/hooks/payout/tok/result',
    });

    // B2B result uses Amount (not TransactionAmount) and TransactionID (no TransactionReceipt)
    const b2bRes = parseB2cResult({
      Result: {
        ResultType: 0,
        ResultCode: 0,
        ResultDesc: 'The service request is processed successfully.',
        OriginatorConversationID: 'ORIG-B2B-1',
        ConversationID: 'CONV-B2B-1',
        TransactionID: 'B2BRECEIPT01',
        ResultParameters: {
          ResultParameter: [
            { Key: 'Amount', Value: 25000 },
            { Key: 'ReceiverPartyPublicName', Value: '522522 - KodiAdvance' },
          ],
        },
      },
    });
    expect(b2bRes).toEqual({
      originatorConversationId: 'ORIG-B2B-1',
      conversationId: 'CONV-B2B-1',
      resultCode: '0',
      resultDesc: 'The service request is processed successfully.',
      receipt: 'B2BRECEIPT01',
      amount: 25_000_00n,
    });

    // B2C result with TransactionAmount + TransactionReceipt still parses identically
    const b2cRes = parseB2cResult({
      Result: {
        ResultCode: 0,
        ResultDesc: 'OK',
        OriginatorConversationID: 'ORIG-B2C-1',
        ConversationID: 'CONV-B2C-1',
        TransactionID: 'TXID',
        ResultParameters: {
          ResultParameter: [
            { Key: 'TransactionAmount', Value: 12000 },
            { Key: 'TransactionReceipt', Value: 'B2CRECEIPT01' },
          ],
        },
      },
    });
    expect(b2cRes).toMatchObject({
      receipt: 'B2CRECEIPT01',
      amount: 12_000_00n,
    });
  });
});
