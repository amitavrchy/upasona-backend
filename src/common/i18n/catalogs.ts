import type { I18nCatalogs } from '@nestjs/i18n';

/** Server-generated messages (OTP, emails, system notifications). Content strings live in the DB as LocalizedText. */
export const catalogs: I18nCatalogs = {
  bn: {
    panjika: { today: 'আজ', tomorrow: 'আগামীকাল', inDays: '{days} দিন পর', reminderTitle: '{when}: {events}', reminderBody: 'পঞ্জিকায় বিস্তারিত দেখুন।' },
    scripture: { reminderTitle: 'আজকের পাঠ', reminderBody: '{plan}: দিন {day}-এর পাঠ অপেক্ষা করছে।' },
    mantra: { title: 'আজকের মন্ত্র' },
    otp: {
      sms: 'আপনার উপাসনা যাচাইকরণ কোড: {code}। {minutes} মিনিটের মধ্যে ব্যবহার করুন।',
      emailSubject: 'উপাসনা যাচাইকরণ কোড',
      emailBody: 'আপনার যাচাইকরণ কোড {code}। এটি {minutes} মিনিট পর্যন্ত বৈধ। আপনি অনুরোধ না করলে এই ইমেইল উপেক্ষা করুন।',
    },
    upasona: {
      morningTitle: 'প্রভাতী উপাসনার সময়',
      eveningTitle: 'সান্ধ্য উপাসনার সময়',
      body: 'কিছুক্ষণ শান্ত হয়ে বসুন, উপাসনায় মন দিন।',
      preReminderTitle: '{minutes} মিনিট পর উপাসনা',
      preReminderBody: 'প্রস্তুত হয়ে নিন, শীঘ্রই উপাসনার সময়।',
      missedTitle: 'আজ একটু সময় করে নেবেন?',
      missedBody: 'উপাসনা যেকোনো সময় শুরু করা যায়। কয়েক মিনিটই যথেষ্ট।',
    },
    export: { ready: 'আপনার ডেটা এক্সপোর্ট প্রস্তুত।' },
    chatbot: { notFound: 'অনুমোদিত উৎসগুলিতে এ বিষয়ে কিছু খুঁজে পাইনি।', blocked: 'দুঃখিত, এই বিষয়ে উত্তর দেওয়া সম্ভব নয়।', error: 'এখন উত্তর দেওয়া যাচ্ছে না, একটু পরে আবার চেষ্টা করুন।' },
    errors: { tooManyOtp: 'অনেকবার চেষ্টা করা হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।', invalidOtp: 'কোডটি সঠিক নয় বা মেয়াদ শেষ।' },
  },
  en: {
    panjika: { today: 'Today', tomorrow: 'Tomorrow', inDays: 'In {days} days', reminderTitle: '{when}: {events}', reminderBody: 'See the panjika for details.' },
    scripture: { reminderTitle: "Today's reading", reminderBody: '{plan}: day {day} is ready for you.' },
    mantra: { title: "Today's mantra" },
    otp: {
      sms: 'Your Upasona verification code: {code}. Use it within {minutes} minutes.',
      emailSubject: 'Your Upasona verification code',
      emailBody: 'Your verification code is {code}. It is valid for {minutes} minutes. If you did not request it, ignore this email.',
    },
    upasona: {
      morningTitle: 'Time for morning upasona',
      eveningTitle: 'Time for evening upasona',
      body: 'Take a few quiet moments for your upasona.',
      preReminderTitle: 'Upasona in {minutes} minutes',
      preReminderBody: 'Get ready, your upasona time is near.',
      missedTitle: 'A few minutes for yourself?',
      missedBody: 'You can begin your upasona any time. Even a few minutes help.',
    },
    export: { ready: 'Your data export is ready.' },
    chatbot: { notFound: "I couldn't find this in the approved sources.", blocked: "Sorry, I can't answer on this topic.", error: "I can't answer right now; please try again shortly." },
    errors: { tooManyOtp: 'Too many attempts. Please try again later.', invalidOtp: 'The code is incorrect or has expired.' },
  },
  hi: {
    panjika: { today: 'आज', tomorrow: 'कल', inDays: '{days} दिन बाद', reminderTitle: '{when}: {events}', reminderBody: 'विवरण पंचांग में देखें।' },
    scripture: { reminderTitle: 'आज का पाठ', reminderBody: '{plan}: दिन {day} का पाठ तैयार है।' },
    mantra: { title: 'आज का मंत्र' },
    otp: {
      sms: 'आपका उपासना सत्यापन कोड: {code}। {minutes} मिनट में उपयोग करें।',
      emailSubject: 'उपासना सत्यापन कोड',
      emailBody: 'आपका सत्यापन कोड {code} है। यह {minutes} मिनट तक मान्य है। यदि आपने अनुरोध नहीं किया, तो इस ईमेल को अनदेखा करें।',
    },
    upasona: {
      morningTitle: 'प्रातःकालीन उपासना का समय',
      eveningTitle: 'सायंकालीन उपासना का समय',
      body: 'कुछ शांत क्षण अपनी उपासना के लिए निकालें।',
      preReminderTitle: '{minutes} मिनट में उपासना',
      preReminderBody: 'तैयार हो जाइए, उपासना का समय निकट है।',
      missedTitle: 'अपने लिए कुछ मिनट?',
      missedBody: 'उपासना कभी भी शुरू की जा सकती है। कुछ मिनट भी पर्याप्त हैं।',
    },
    export: { ready: 'आपका डेटा एक्सपोर्ट तैयार है।' },
    chatbot: { notFound: 'स्वीकृत स्रोतों में यह जानकारी नहीं मिली।', blocked: 'क्षमा करें, इस विषय पर उत्तर नहीं दिया जा सकता।', error: 'अभी उत्तर नहीं दिया जा सकता, थोड़ी देर बाद पुनः प्रयास करें।' },
    errors: { tooManyOtp: 'बहुत अधिक प्रयास। कृपया बाद में पुनः प्रयास करें।', invalidOtp: 'कोड गलत है या समाप्त हो गया है।' },
  },
  sa: {
    panjika: { today: 'अद्य', tomorrow: 'श्वः', inDays: '{days} दिनानन्तरम्', reminderTitle: '{when}: {events}', reminderBody: 'पञ्चाङ्गे पश्यतु।' },
    scripture: { reminderTitle: 'अद्यतनः पाठः', reminderBody: '{plan}: दिनम् {day}' },
    mantra: { title: 'अद्यतनः मन्त्रः' },
    upasona: { morningTitle: 'प्रातःसन्ध्योपासनम्', eveningTitle: 'सायंसन्ध्योपासनम्' },
    chatbot: { notFound: 'अनुमोदितेषु स्रोतस्सु एतत् न लब्धम्।', blocked: 'क्षम्यताम्, अस्मिन् विषये उत्तरं दातुं न शक्यते।', error: 'इदानीम् उत्तरं न शक्यम्, किञ्चित्कालानन्तरं पुनः प्रयतताम्।' },
  },
};
