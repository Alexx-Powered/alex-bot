import {morningPlan} from './morning-calendar.mjs';
import {renderMorningChart} from './morning-chart.mjs';
import {withHeavyWork} from './heavy-work.mjs';
import {ScheduledMorningWeather} from './morning-weather.mjs';
import {measureSpan} from './telemetry.mjs';
export class MorningReportService{
  constructor({commands,scheduledCommands,home,worker,now=Date.now,chart=renderMorningChart}){Object.assign(this,{commands,worker,now,chart});this.scheduledCommands=scheduledCommands??new ScheduledMorningWeather(commands,{home});}
  plan(){return morningPlan(this.now());}
  async create({secondPlace,...options}={}){
    const now=this.now();
    if(secondPlace&&(!options.scheduledMorning||!options.fixedPlace))throw Error('INVALID_CITY');
    const first=await this.#prepare(options,now);
    const second=secondPlace?await this.#prepare({...options,fixedPlace:secondPlace},now):null;
    const image=await withHeavyWork(()=>measureSpan('weather_render',()=>this.chart({
      ...first.chart,...(second?{second:second.chart}:{})
    })),'image');
    if(!second)return {...first.summary,image};
    const {plan}=first.chart;
    return {ok:true,date:plan.date,cities:[plan.city,second.chart.plan.city],image,
      text:plan.cityName+'、'+second.chart.plan.cityName+'早安日报：今日天气与户外指数。',
      reports:[first.summary,second.summary]};
  }
  async #prepare({scheduledMorning=false,fixedPlace,retrySources=true,backupWeather=true,visualCrossingWeather=false},now){
    const plan=morningPlan(now);
    if(fixedPlace){plan.city=fixedPlace.id;plan.cityName=fixedPlace.name;}
    const brief=await (scheduledMorning===true?this.scheduledCommands:this.commands).briefing({cities:[plan.city],...(fixedPlace?{fixedPlace}:{}),renderImage:false,includeData:true,
      ...(scheduledMorning===true&&retrySources===false?{retrySources:false}:{}),
      ...(scheduledMorning===true?{backupWeather}:{}),
      ...(scheduledMorning===true&&visualCrossingWeather===true?{visualCrossingWeather:true}:{})});
    if(brief.date!==plan.date||brief.cities[0]!==plan.city)throw new Error('MORNING_DATE_CITY_CHANGED');
    if(scheduledMorning===true&&brief.morningQuality?.complete!==true)throw Object.assign(new Error('MORNING_DATA_INCOMPLETE'),{
      code:'MORNING_DATA_INCOMPLETE',morningQuality:brief.morningQuality??{complete:false,missing:['weather','air'],retried:[]},
      retryable:brief.retryable===true,causeCode:brief.causeCode,httpStatus:brief.httpStatus,
    });
    const input=brief.inputs;
    const data={now:new Date(now).toISOString(),...plan,weather:input.weather[0],air:input.air};
    let analysis;
    if(input.outdoorIndex&&!input.weather.some(item=>item?.simulated===true)){
      analysis={date:plan.date,city:plan.city,windows:[],outdoorIndex:input.outdoorIndex,
        title:'户外指数',summary:'上午、下午分别评分，采用较高分。',recommendation:null,notes:[]};
    }else try{
      analysis=await this.worker.run({type:'morning',data},async()=>{throw new Error('MORNING_RPC_DENIED');},r=>{
        if(r.kind!=='analysis'||!r.report||r.report.date!==plan.date||r.report.city!==plan.city||!Array.isArray(r.report.windows)||r.report.windows.length>3)throw new Error('MORNING_ANALYSIS_INVALID');
        return r.report;
      });
    }catch{analysis={date:plan.date,city:plan.city,title:'运动建议暂不可用',summary:'分析服务未完成，暂不推荐户外运动时段。',windows:[],recommendation:null,notes:['运动分析暂不可用']};}
    return {chart:{inputs:input,analysis,plan},summary:{ok:true,date:plan.date,cities:[plan.city],text:`${plan.cityName}早安日报：今日天气与户外指数。`,analysis,plan,
      ...(brief.morningQuality?{morningQuality:brief.morningQuality,
        pm25Source:input.air?.source?.model==='gefs_aerosols'?'gefs_aerosols':'cams_global'}:{})}};
  }
}
