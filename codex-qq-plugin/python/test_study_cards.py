"""Regression cases from the two 12:44 commands and synthetic variations."""
import unittest
from campus_request import StudyTurns, study_card_request
from campus_regions import REGIONS, resolve_regions
from group_features import FEATURE_KEYS

DAY='2026-12-12'


def parse(text, previous=None):
    return study_card_request.invoke(dict(text=text,today=DAY,previous=previous))


class StudyCardTests(unittest.TestCase):
    def test_seats_aliases_and_combined_areas(self):
        for letter in 'ABCDEFG':
            for form in ['新主楼{}','新主楼{}座','新主楼{}区','{}座','{}区']:
                name=form.format(letter.lower())
                with self.subTest(name=name):
                    expected=['新主楼'+letter+'座']
                    self.assertEqual(parse(name+'自习')['regions'],expected)
                    self.assertEqual(resolve_regions(None,regions=[name])[0],expected)
            self.assertEqual(resolve_regions(None,'新主楼',[letter])[0],['新主楼'+letter+'座'])
        for alias, area in [('三号楼','三号楼'),('3号楼','三号楼'),('第三教学楼','三号楼'),
                            ('主楼','主楼'),('老主楼','主楼'),('旧主楼','主楼'),('主M','主M'),('主中','主M'),
                            ('主楼北','主北'),('主南','主南'),('主北','主北'),('主楼南','主南')]:
            self.assertEqual(parse('去'+alias+'上自习')['regions'],[area],alias)
        self.assertEqual(parse('新主楼自习')['regions'],REGIONS[5:])
        self.assertEqual(parse('主北和新主楼AC座自习')['regions'],['主北','新主楼A座','新主楼C座'])
        self.assertEqual(parse('帮我查一下新主楼A座和F座的全天课表')['view'],'full')

    def test_spoken_requests(self):
        for text in ['我要去新主楼F自习','新主楼F自习','大肥鱼 我要去新主楼F自习','大肥鱼 新主楼F自习',
                     '新主楼 f 区上自习！','我想去新主楼Ｆ座自习一会儿','新主楼F还有空教室吗',
                     '给我推荐个新主楼F的空教室','新主楼F哪里能自习啊','帮我看看新主楼F有没有空教室呗',
                     '现在去新主楼F自习去哪间','想在新主楼F找个地方自习','新主楼F能上自习吗',
                     '我打算去新主楼F座上自习','新主楼F还有没有能自习的地方呀','新主楼F有空教室没',
                     '我准备去新主楼F自习，推荐个教室','新主楼F哪间教室可以自习','新主楼F有地方自习吗']:
            with self.subTest(text=text):
                result=parse(text)
                self.assertEqual(result.get('regions'),['新主楼F座'])
                self.assertEqual(result['view'],'compact')
        self.assertEqual(parse('明晚去主M自习')['date'],'2026-12-13')
        self.assertEqual(parse('后天早上三号楼自习')['session'],'morning')

    def test_ambiguous_negative_reminder_or_exact_room_not_hijacked(self):
        for text in ['主楼着火了','去新主楼F怎么走','我不去新主楼F自习','别查新主楼F空教室',
                     '我昨天去了新主楼F自习','我刚在主楼自习完','新主楼F自习真舒服',
                     '我在新主楼F自习','我现在在三号楼上自习','我正在主北自习',
                     '新主楼F自习用英语怎么说','提醒我去新主楼F自习','明天后天主楼自习',
                     '新主楼F203能用吗','新主楼F三层哪里能自习','新主楼F附近空教室',
                     '新主楼H座自习','沙河三号楼自习','新主楼F自习两个小时','新主楼F 14:00到16:00自习',
                     '新主楼F自习，顺便查天气','新主楼F下午和晚上自习','明天呢','F呢','主北呢','我在新主楼F自习了']:
            self.assertEqual(parse(text),{},text)

    def test_turns_keep_only_the_same_members_last_scope(self):
        t=[0]
        turns=StudyTurns(lambda:t[0])
        def ask(text,session='g1',speaker='member-a',day=DAY,**options):
            packet=dict(sessionKey=session,text=text,context=dict(scope='group',currentSpeaker=speaker,access='white',**options))
            decision=turns.select(packet,day)
            if decision:
                name,args,route=decision
                turns.remember(packet,day,{'view':'compact',**args})
                return name,args,route
        self.assertEqual(ask('新主楼F自习')[2],'explicit')
        self.assertIsNone(ask('那晚上呢',speaker='member-b'))
        self.assertIsNone(ask('那晚上呢',session='g2'))
        for phrase,region,date,session in [
                ('那晚上呢','新主楼F座',DAY,'evening'),('换成A座吧','新主楼A座',DAY,'evening'),
                ('主北呢','主北',DAY,'evening'),('明天呢','主北','2026-12-13','evening'),
                ('换到主M','主M','2026-12-13','evening'),('那下午呢','主M','2026-12-13','afternoon'),
                ('那F呢','新主楼F座','2026-12-13','afternoon'),('今天呢','新主楼F座',DAY,'afternoon')]:
            name,args,route=ask(phrase)
            self.assertEqual((args['regions'],args['date'],args['session'],route),([region],date,session,'followup'))
            self.assertEqual(name,'buaa_classroom_query' if date!=DAY else 'buaa_classroom_recommend')
        self.assertIsNone(ask('北京天气'))
        self.assertIsNone(ask('主北呢'))
        ask('新主楼F自习')
        t[0]+=601
        self.assertIsNone(ask('明天呢'))
        ask('主M自习')
        self.assertIsNone(ask('那下午呢',day='2026-12-13'))
        ask('主M自习',policyRevision=2)
        self.assertIsNone(ask('晚上呢',policyRevision=3))
        disabled=dict.fromkeys(FEATURE_KEYS,True)
        disabled['campus']=False
        self.assertIsNone(ask('主M自习',features=disabled))
        disabled.update(campus=True,memory=False)
        self.assertTrue(ask('主北自习',features=disabled))
        self.assertIsNone(ask('换到主南',features=disabled))

    def test_full_day_and_session_switches(self):
        scope=parse('查询新主楼A座全天课表')
        self.assertEqual(scope['view'],'full')
        self.assertEqual(parse('主楼呢',scope)['view'],'full')
        self.assertEqual(parse('那下午呢',scope)['view'],'compact')
        self.assertEqual(parse('下午三号楼空教室情况')['session'],'afternoon')
        self.assertEqual(parse('晚上呢',dict(scope,session='morning'))['session'],'evening')
        self.assertEqual(parse('换一个',scope),{})
        self.assertEqual(parse('我不想去新主楼F自习',scope),{})
