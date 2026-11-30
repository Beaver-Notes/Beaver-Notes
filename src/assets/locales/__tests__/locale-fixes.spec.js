import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function locale(code) {
  const path = resolve(process.cwd(), 'src/assets/locales', code + '.json');
  return JSON.parse(readFileSync(path, 'utf8'));
}

function get(obj, path) {
  return path.split('.').reduce((value, key) => value?.[key], obj);
}

const expected = {
  en: {
    'onboarding.migrationDetectionFound': "Found your legacy workspace. It's ready to import.",
    'account.changePasswordDescription':
      'We verify your current password, change it, and sign out your other sessions.',
    'settings.exportMessage': 'Export notes as',
    'account.cantSignIn': "Can't sign in?",
    'settings.confirmDelete': 'Are you sure you want to delete {name} (id: {id})?',
  },
  ar: {
    'settings.body': 'هذه الملاحظة مشفرة. أدخل كلمة المرور لفتحها.',
    'account.recoveryCode': 'رمز الاسترداد',
  },
  de: {
    'settings.body': 'Diese Notiz ist verschlüsselt. Geben Sie Ihr Passwort ein, um sie zu öffnen.',
    'settings.encryptionPassphrase': 'Verschlüsselungs-Passphrase',
  },
  es: {
    'settings.body': 'Esta nota está cifrada. Introduce tu contraseña para abrirla.',
    'account.recoveryCode': 'Código de recuperación',
  },
  fr: {
    'settings.body': "Cette note est chiffrée. Saisissez votre mot de passe pour l'ouvrir.",
    'settings.encryptionPassphrase': 'Clé de chiffrement',
  },
  it: {
    'settings.body': 'Questa nota è crittografata. Inserisci la password per aprirla.',
    'settings.encryptionPassphrase': 'Passphrase di crittografia',
  },
  nl: {
    'settings.body': 'Deze notitie is versleuteld. Voer je wachtwoord in om hem te openen.',
    'paperBlock.ruled': 'Gelijnd',
  },
  pt: {
    'settings.body': 'Esta nota está criptografada. Digite sua senha para abri-la.',
    'settings.general': 'Geral',
  },
  ru: {
    'settings.body': 'Эта заметка зашифрована. Введите пароль, чтобы открыть её.',
    'settings.revoke': 'Отозвать',
  },
  tr: {
    'settings.body': 'Bu not şifreli. Açmak için parolanızı girin.',
    'settings.confirmDelete': '"{name}" (kimlik: {id}) öğesini silmek istediğinizden emin misiniz?',
  },
  uk: {
    'settings.body': 'Цю нотатку зашифровано. Введіть пароль, щоб відкрити її.',
    'account.recoveryCode': 'Код відновлення',
  },
  vi: {
    'settings.body': 'Ghi chú này đã được mã hoá. Nhập mật khẩu để mở.',
    'settings.invalidData': 'Dữ liệu không hợp lệ',
  },
  zh: {
    'settings.body': '此笔记已加密，请输入密码打开。',
    'index.notFound': '未找到选项',
  },
};

describe('locale humanizer fixes', () => {
  for (const [code, patches] of Object.entries(expected)) {
    it(code + ' uses the reviewed wording', () => {
      const data = locale(code);
      for (const [path, value] of Object.entries(patches)) {
        expect(get(data, path)).toBe(value);
      }
    });
  }
});


function flatten(obj, prefix = '', out = []) {
  for (const [key, value] of Object.entries(obj || {})) {
    const path = prefix ? prefix + '.' + key : key;
    if (typeof value === 'string') out.push([path, value]);
    else if (value && typeof value === 'object') flatten(value, path, out);
  }
  return out;
}

const codes = ['ar', 'de', 'es', 'fr', 'he', 'it', 'nl', 'pt', 'ru', 'tr', 'uk', 'vi', 'zh'];
const english = new Map(flatten(locale('en')));

describe('locale cleanliness', () => {
  for (const code of codes) {
    it(code + ' has no em dashes or untranslated long English copy', () => {
      const pairs = flatten(locale(code));
      expect(pairs.filter(([, value]) => value.includes('—'))).toEqual([]);
      const identical = pairs.filter(
        ([path, value]) =>
          value.length > 40 && english.get(path) === value && !/https?:|@/.test(value),
      );
      expect(identical).toEqual([]);
    });
  }
});

describe('recovery code copy', () => {
  const codes = ['en', 'ar', 'de', 'es', 'fr', 'he', 'it', 'nl', 'pt', 'ru', 'tr', 'uk', 'vi', 'zh'];
  for (const code of codes) {
    it(code + ' uses a short explanation and a three-line secret map', () => {
      const data = locale(code);
      const body = get(data, 'settings.recoveryCodeBody');
      const map = get(data, 'whatUnlocksWhat');
      expect(body.length).toBeLessThanOrEqual(160);
      expect(body).not.toContain('—');
      expect(body).not.toMatch(/[0-9a-f]{32,}/i);
      const lines = map.split('\n').filter((line) => line.trim() !== '');
      expect(lines).toHaveLength(3);
      expect(map).not.toContain('—');
    });
  }
});
